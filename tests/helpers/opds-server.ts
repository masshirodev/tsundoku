/**
 * A fake OPDS server for the specs (doc/OPDS.md, "Testing"): never a real
 * Komga, Kavita or Calibre-Web, and never a real series' title. Three
 * flavours, each shaped as that server shapes its catalog, as far as the
 * specs need (doc/OPDS.md names the sources the shapes were read from):
 *
 * - `komga`: OPDS 2.0 at `/opds/v2/catalog` (groups, a DiViNa manifest per
 *   book) and 1.2 at `/opds/v1.2/catalog` (PSE pages, from 0), behind HTTP
 *   Basic or an `X-API-Key`, answering 401 with a Basic challenge.
 * - `kavita`: 1.2 only, at `/api/opds/<key>`, the key in the address its only
 *   sign-in; PSE pages typed `image/jpeg` whatever they are.
 * - `calibre`: 1.2 at `/opds`, behind Basic, whole files only: a CBZ, a CBR,
 *   a book in both CBZ and PDF, a PDF, and an EPUB (NOT READ YET there; Komga
 *   and Kavita stream it page by page, as they stream every book).
 *
 * The whole files are real (`wholeBytes`): a CBZ and a CBR (RAR 5, stored) of
 * the book's own pages, and a PDF of three JPEG pages, the scan-shaped
 * `tide-charts.pdf` of tests/fixtures/formats/. Only an EPUB, which nothing
 * downloads, is a few bytes that are not one. Every file route answers
 * `Range`, as Calibre-Web's does whatever the file, and each acquisition link
 * says the length of the bytes it serves.
 *
 * Every request is recorded, with its headers, so a spec can say what a
 * server was sent (an Authorization header, through the fetcher too). A
 * server can be taken down (`setDown`), and one started with `hold` keeps
 * every ranged request unanswered until `release()`.
 */
import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { samplePage } from '../../src/lib/server/pages/sample.ts';
import { zip } from '../../src/lib/server/zip-write.ts';
import { rar5, type Member } from '../fixtures/formats/rar.ts';

export const OPDS_USER = 'reader';
export const OPDS_PASSWORD = 'open-sesame';
export const OPDS_API_KEY = 'komga-key-0123456789abcd';
export const KAVITA_KEY = 'kavitakey0123456789c0de';

export type Flavour = 'komga' | 'kavita' | 'calibre';

type FakeFormat = 'cbz' | 'cbr' | 'pdf' | 'epub';
type FakeBook = {
	id: string;
	title: string;
	pages: number;
	formats: FakeFormat[];
};
type FakeSeries = { id: string; title: string; library: string; books: FakeBook[] };

/** Invented titles only (AGENTS.md: never a real series' title). */
export const LIBRARY: FakeSeries[] = [
	{
		id: 's1',
		title: 'Lantern Harbor',
		library: 'Manga',
		books: [
			{ id: 'b11', title: 'Lantern Harbor Vol. 01', pages: 4, formats: ['cbz'] },
			{ id: 'b12', title: 'Lantern Harbor Vol. 02', pages: 4, formats: ['cbz'] },
			{ id: 'b13', title: 'Lantern Harbor Vol. 03', pages: 3, formats: ['cbr'] }
		]
	},
	{
		id: 's2',
		title: 'Paper Comet',
		library: 'Manga',
		books: [
			{ id: 'b21', title: 'Paper Comet Vol. 01', pages: 3, formats: ['cbz'] },
			{ id: 'b22', title: 'Paper Comet Guidebook', pages: 2, formats: ['pdf'] }
		]
	},
	{
		id: 's3',
		title: 'Quiet Orchard',
		library: 'Comics',
		books: [
			{ id: 'b31', title: 'Quiet Orchard Vol. 1', pages: 3, formats: ['cbz'] },
			{ id: 'b32', title: 'Quiet Orchard Vol. 2', pages: 3, formats: ['cbr'] },
			{ id: 'b33', title: 'Quiet Orchard Vol. 3', pages: 2, formats: ['cbz', 'pdf'] },
			{ id: 'b34', title: 'Quiet Orchard Vol. 4', pages: 2, formats: ['epub'] }
		]
	}
];

const TYPES = {
	cbz: 'application/vnd.comicbook+zip',
	cbr: 'application/vnd.comicbook-rar',
	pdf: 'application/pdf',
	epub: 'application/epub+zip'
};

const pageCache = new Map<string, Buffer>();
export function pageBytes(book: string, n: number): Buffer {
	const key = `${book}:${n}`;
	let b = pageCache.get(key);
	if (!b) {
		b = samplePage([...book].reduce((a, c) => a + c.charCodeAt(0), 0) % 360, n);
		pageCache.set(key, b);
	}
	return b;
}

/** A book's pages as an archive's members: PNGs, `001.png` on. */
const membersOf = (book: FakeBook) =>
	Array.from({ length: book.pages }, (_, i) => ({
		name: `${String(i + 1).padStart(3, '0')}.png`,
		data: pageBytes(book.id, i)
	}));

/** A book's CBZ: its pages as PNGs, `001.png` on. */
export function cbzBytes(book: FakeBook): Buffer {
	return zip(membersOf(book));
}

let pdf: Buffer | undefined;
/**
 * A book's file in one of its formats, as the file route serves it: the CBZ;
 * a CBR of the same pages (a RAR 5 of stored members, which bsdtar and the
 * decoder both read); for a PDF, `tide-charts.pdf`, three pages that are one
 * JPEG each, so a computer reads it too, whatever the book's own page count
 * (the stream's, and Calibre-Web streams nothing). An EPUB is not one: nothing
 * downloads it.
 */
export function wholeBytes(book: FakeBook, format: FakeFormat): Buffer {
	if (format === 'cbz') return cbzBytes(book);
	if (format === 'cbr') return rar5(membersOf(book).map((p): Member => [p.name, p.data]));
	if (format === 'pdf')
		return (pdf ??= readFileSync(new URL('../fixtures/formats/tide-charts.pdf', import.meta.url)));
	return Buffer.from(`not really a ${format}`);
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const UPDATED = '2026-11-01T10:00:00Z';

function atom(id: string, title: string, self: string, entries: string[], extra = ''): string {
	return `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:opds="http://opds-spec.org/2010/catalog"
	xmlns:pse="http://vaemendis.net/opds-pse/ns" xmlns:thr="http://purl.org/syndication/thread/1.0">
<id>${esc(id)}</id><title>${esc(title)}</title><updated>${UPDATED}</updated>
<link rel="self" href="${esc(self)}" type="application/atom+xml;profile=opds-catalog;kind=navigation"/>
${extra}
${entries.join('\n')}
</feed>`;
}

const navEntry = (title: string, href: string, count?: number) =>
	`<entry><title>${esc(title)}</title><id>${esc(href)}</id><updated>${UPDATED}</updated>
<link rel="subsection" href="${esc(href)}" type="application/atom+xml;profile=opds-catalog;kind=navigation"${count !== undefined ? ` thr:count="${count}"` : ''}/></entry>`;

export type OpdsServer = {
	url: string;
	/** Every request it was sent, oldest first. */
	requests: { method: string; url: string; headers: IncomingMessage['headers'] }[];
	/** Make it stop answering (the server away from home) or answer again. */
	setDown(down: boolean): void;
	/** How many ranged requests the hold is keeping unanswered (`hold`). */
	held(): number;
	/** Answer every held request and stop holding: what comes next is answered at once. */
	release(): void;
	/** A server that holds (`hold`) closes every connection too, a held one's included, so a case's teardown never waits on it. */
	close(): Promise<void>;
};

export type OpdsServerOptions = {
	flavour: Flavour;
	/** Ask for a sign-in (Komga, Calibre-Web). Kavita's key is in its address whatever this says. */
	auth?: boolean;
	host?: string;
	port?: number;
	/**
	 * Hold every request with a `Range` header (a book's download, piece by
	 * piece) unanswered until `release()`, so a KEEP OFFLINE stays running for
	 * as long as a case needs. A request with none (a feed, a sign-in, a cover,
	 * a page) is answered as ever. Off unless asked; a case that holds starts a
	 * server of its own, since a hold on a shared one would hold every other
	 * case's download.
	 */
	hold?: boolean;
};

export async function startOpdsServer(o: OpdsServerOptions): Promise<OpdsServer> {
	const requests: OpdsServer['requests'] = [];
	let down = false;
	let holding = o.hold ?? false;
	const held: (() => void)[] = [];
	const auth = o.auth ?? o.flavour !== 'kavita';
	const server: Server = createServer((req, res) => {
		requests.push({ method: req.method ?? 'GET', url: req.url ?? '/', headers: req.headers });
		if (holding && req.headers.range) held.push(() => answer(req, res));
		else answer(req, res);
	});
	function answer(req: IncomingMessage, res: ServerResponse): void {
		if (down) {
			req.socket.destroy();
			return;
		}
		const url = new URL(req.url ?? '/', 'http://x');
		const send = (
			status: number,
			type: string,
			body: string | Buffer,
			headers: Record<string, string> = {}
		) => {
			res.writeHead(status, { 'content-type': type, ...headers });
			res.end(body);
		};
		const signedIn = () => {
			if (!auth) return true;
			const h = req.headers.authorization ?? '';
			if (h === `Basic ${Buffer.from(`${OPDS_USER}:${OPDS_PASSWORD}`).toString('base64')}`)
				return true;
			return o.flavour === 'komga' && req.headers['x-api-key'] === OPDS_API_KEY;
		};
		const challenge = () =>
			send(401, 'text/plain', 'Unauthorized', { 'www-authenticate': 'Basic realm="Realm"' });

		if (o.flavour === 'kavita') {
			const m = /^\/api\/opds\/([^/]+)(\/.*)?$/.exec(url.pathname);
			if (!m) return send(404, 'text/html', '<html><head><title>Kavita</title></head></html>');
			if (m[1] !== KAVITA_KEY) return send(401, 'text/plain', 'bad key');
			return handle('kavita', `/api/opds/${KAVITA_KEY}`, m[2] ?? '/', url, send, req.headers.range);
		}
		if (url.pathname === '/' || url.pathname === '/index.html')
			return send(
				200,
				'text/html',
				'<!doctype html><html><head><title>A Home Server</title></head><body>hi</body></html>'
			);
		const prefix = o.flavour === 'komga' ? /^\/opds\/(v1\.2|v2)(\/.*)?$/ : /^\/opds(\/.*)?$/;
		const m = prefix.exec(url.pathname);
		// Calibre-Web signs in per route: an address it has no route for is a 404 first.
		const known = o.flavour !== 'calibre' || !m?.[1] || /^\/(x|books)\//.test(m[1]);
		if (!m || !known)
			return send(404, 'text/html', '<html><head><title>Not found</title></head></html>');
		if (!signedIn()) return challenge();
		if (o.flavour === 'komga')
			return handle(
				m[1] === 'v2' ? 'komga2' : 'komga',
				`/opds/${m[1]}`,
				m[2] ?? '/',
				url,
				send,
				req.headers.range
			);
		return handle('calibre', '/opds', m[1] ?? '/', url, send, req.headers.range);
	}
	await new Promise<void>((r) => server.listen(o.port ?? 0, o.host ?? '127.0.0.1', r));
	const { port } = server.address() as AddressInfo;
	const host = o.host ?? '127.0.0.1';
	const base =
		o.flavour === 'kavita'
			? `http://${host}:${port}/api/opds/${KAVITA_KEY}`
			: `http://${host}:${port}`;
	return {
		url: base,
		requests,
		setDown: (d) => (down = d),
		held: () => held.length,
		release() {
			holding = false;
			for (const go of held.splice(0)) go();
		},
		close: () =>
			new Promise((r) => {
				// A held request's socket is still open, and close() would wait for it.
				// Only a server that holds cuts its connections: the others close as ever.
				if (o.hold) server.closeAllConnections();
				server.close(() => r());
			})
	};
}

type Send = (
	status: number,
	type: string,
	body: string | Buffer,
	headers?: Record<string, string>
) => void;
const ATOM = 'application/atom+xml;profile=opds-catalog;charset=utf-8';
const JSON2 = 'application/opds+json';

/**
 * A whole file, in pieces when a range is asked, as Calibre-Web's file route
 * gives them whatever the file: a range asked is a range sent, one past the
 * end is a 416, and none is the file at once.
 */
function sendWhole(send: Send, type: string, whole: Buffer, name: string, range?: string): void {
	const r = /^bytes=(\d+)-(\d+)$/.exec(range ?? '');
	if (r) {
		const from = Number(r[1]);
		if (from >= whole.length)
			return send(416, 'text/plain', '', { 'content-range': `bytes */${whole.length}` });
		const to = Math.min(Number(r[2]), whole.length - 1);
		return send(206, type, whole.subarray(from, to + 1), {
			'content-range': `bytes ${from}-${to}/${whole.length}`
		});
	}
	return send(200, type, whole, { 'content-disposition': `attachment; filename="${name}"` });
}

function bookById(id: string): FakeBook | undefined {
	return LIBRARY.flatMap((s) => s.books).find((b) => b.id === id);
}
function seriesOf(id: string): FakeSeries | undefined {
	return LIBRARY.find((s) => s.books.some((b) => b.id === id));
}

function handle(
	flavour: Flavour | 'komga2',
	prefix: string,
	path: string,
	url: URL,
	send: Send,
	range?: string
): void {
	// Pages and files, shared by every flavour.
	let m = /^\/books\/([^/]+)\/pages\/(\d+)$/.exec(path);
	if (m) {
		const book = bookById(m[1]);
		// PSE counts from 0 (1.2); Komga's 2.0 manifest from 1.
		const n = Number(m[2]) - (flavour === 'komga2' ? 1 : 0);
		if (!book || n < 0 || n >= book.pages) return send(404, 'text/plain', 'no page');
		return send(200, 'image/png', pageBytes(book.id, n));
	}
	m = /^\/books\/([^/]+)\/file\/(cbz|cbr|pdf|epub)$/.exec(path);
	if (m) {
		const book = bookById(m[1]);
		if (!book) return send(404, 'text/plain', 'no book');
		const format = m[2] as FakeFormat;
		return sendWhole(send, TYPES[format], wholeBytes(book, format), `${book.id}.${format}`, range);
	}
	if (flavour === 'komga2') return komga2(path, url, send);
	const self = url.pathname + url.search;
	const streams = flavour !== 'calibre';
	const bookEntry = (b: FakeBook, s: FakeSeries) => {
		const files = b.formats
			.map(
				(f) =>
					`<link rel="http://opds-spec.org/acquisition" href="${prefix}/books/${b.id}/file/${f}" type="${TYPES[f]}" title="${f.toUpperCase()}" length="${f === 'epub' ? 1000 : wholeBytes(b, f).length}"/>`
			)
			.join('');
		const pse = streams
			? `<link rel="http://vaemendis.net/opds-pse/stream" href="${prefix}/books/${b.id}/pages/{pageNumber}" type="image/jpeg" pse:count="${b.pages}"/>`
			: '';
		return `<entry><title>${esc(b.title)}</title><id>urn:fake:${b.id}</id><updated>${UPDATED}</updated>
<author><name>Mio Sakuraba</name></author><summary>A book of ${esc(s.title)}.</summary>
<link rel="http://opds-spec.org/image" href="${prefix}/books/${b.id}/pages/0" type="image/png"/>
<link rel="http://opds-spec.org/image/thumbnail" href="${prefix}/books/${b.id}/pages/0" type="image/png"/>
${files}${pse}</entry>`;
	};
	const searchLink =
		flavour === 'calibre'
			? `<link rel="search" type="application/atom+xml" href="${prefix}/x/search/{searchTerms}"/>`
			: `<link rel="search" type="application/opensearchdescription+xml" href="${prefix}/x/search"/>`;
	const nav = (title: string, rel: string, count?: number) =>
		navEntry(title, `${prefix}/x/${rel}`, count);
	// Relative addresses resolve against the feed's own: keep every feed one level down.
	if (path === '/' || path === '/catalog') {
		const title =
			flavour === 'komga' ? 'Komga OPDS catalog' : flavour === 'kavita' ? 'Kavita' : 'Calibre-Web';
		const entries =
			flavour === 'calibre'
				? [
						nav('Recently added Books', 'latest'),
						nav('Series', 'series'),
						nav('Authors', 'authors')
					]
				: flavour === 'kavita'
					? [
							nav('On Deck', 'deck'),
							nav('Recently Added', 'latest'),
							nav('All Libraries', 'libraries')
						]
					: [
							nav('Keep Reading', 'keep'),
							nav('On Deck', 'deck'),
							nav('All series', 'series'),
							nav('Latest books', 'latest'),
							nav('All libraries', 'libraries')
						];
		return send(200, ATOM, atom('root', title, self, entries, searchLink));
	}
	if (path === '/x/search')
		return send(
			200,
			'application/opensearchdescription+xml',
			`<?xml version="1.0"?><OpenSearchDescription xmlns="http://a9.com/-/spec/opensearch/1.1/"><ShortName>Search</ShortName>
<Url type="application/atom+xml;profile=opds-catalog;kind=acquisition" template="${prefix}/x/find?q={searchTerms}"/></OpenSearchDescription>`
		);
	m = /^\/x\/(?:search\/(.+)|find)$/.exec(path);
	if (m) {
		const q = (m[1] ? decodeURIComponent(m[1]) : (url.searchParams.get('q') ?? '')).toLowerCase();
		const hits = LIBRARY.filter((s) => s.title.toLowerCase().includes(q));
		return send(
			200,
			ATOM,
			atom(
				'search',
				'Search',
				self,
				hits.map((s) => nav(s.title, `series-${s.id}`, s.books.length))
			)
		);
	}
	if (path === '/x/libraries') {
		const libs = [...new Set(LIBRARY.map((s) => s.library))];
		return send(
			200,
			ATOM,
			atom(
				'libraries',
				'All libraries',
				self,
				libs.map((l) => nav(l, `library-${l}`, LIBRARY.filter((s) => s.library === l).length))
			)
		);
	}
	m = /^\/x\/library-(.+)$/.exec(path);
	if (m) {
		const lib = decodeURIComponent(m[1]);
		return send(
			200,
			ATOM,
			atom(
				`lib-${lib}`,
				lib,
				self,
				LIBRARY.filter((s) => s.library === lib).map((s) => nav(s.title, `series-${s.id}`))
			)
		);
	}
	if (path === '/x/series') {
		// Two to a page: MORE ↓ is walked.
		const page = Number(url.searchParams.get('page') ?? '0');
		const slice = LIBRARY.slice(page * 2, page * 2 + 2);
		const next =
			(page + 1) * 2 < LIBRARY.length
				? `<link rel="next" href="${prefix}/x/series?page=${page + 1}" type="${ATOM}"/>`
				: '';
		return send(
			200,
			ATOM,
			atom(
				'series',
				'All series',
				self,
				slice.map((s) => nav(s.title, `series-${s.id}`)),
				next
			)
		);
	}
	m = /^\/x\/series-(s\d)$/.exec(path);
	if (m) {
		const s = LIBRARY.find((x) => x.id === m![1]);
		if (!s) return send(404, 'text/plain', 'no series');
		return send(
			200,
			ATOM,
			atom(
				`series-${s.id}`,
				s.title,
				self,
				s.books.map((b) => bookEntry(b, s))
			)
		);
	}
	if (path === '/x/latest' || path === '/x/keep' || path === '/x/deck') {
		const books = LIBRARY.flatMap((s) => s.books.map((b) => ({ b, s })));
		const pick = path === '/x/latest' ? books : books.slice(0, 2);
		return send(
			200,
			ATOM,
			atom(
				path,
				path.slice(3),
				self,
				pick.map(({ b, s }) => bookEntry(b, s))
			)
		);
	}
	send(404, 'text/plain', 'not here');
}

/** Komga's OPDS 2.0, as far as the specs need: groups on the root, a series' publications, DiViNa manifests. */
function komga2(path: string, url: URL, send: Send): void {
	const pub = (b: FakeBook) => {
		const s = seriesOf(b.id)!;
		return {
			metadata: {
				title: b.title,
				identifier: `urn:fake:${b.id}`,
				modified: UPDATED,
				numberOfPages: b.pages,
				belongsTo: {
					series: [
						{
							name: s.title,
							position: s.books.indexOf(b) + 1,
							links: [{ href: `/opds/v2/series/${s.id}`, type: JSON2 }]
						}
					]
				}
			},
			links: [
				{ rel: 'self', href: `/opds/v2/books/${b.id}/manifest`, type: 'application/divina+json' },
				...b.formats.map((f) => ({
					rel: 'http://opds-spec.org/acquisition',
					href: `/opds/v2/books/${b.id}/file/${f}`,
					type: TYPES[f]
				}))
			],
			images: [{ href: `/opds/v2/books/${b.id}/pages/1`, type: 'image/png', width: 800 }]
		};
	};
	const links = (self: string) => [
		{ rel: 'self', href: self, type: JSON2 },
		{ rel: 'start', href: '/opds/v2/catalog', type: JSON2 },
		{ rel: 'search', href: '/opds/v2/search{?query}', type: JSON2, templated: true }
	];
	if (path === '/catalog')
		return send(
			200,
			JSON2,
			JSON.stringify({
				metadata: { title: 'All libraries - Recommended' },
				links: links('/opds/v2/catalog'),
				navigation: [
					{ title: 'Browse', href: '/opds/v2/series', type: JSON2 },
					{ title: 'Libraries', href: '/opds/v2/libraries', type: JSON2 }
				],
				groups: [
					{
						metadata: { title: 'Keep Reading', numberOfItems: 2 },
						links: [{ rel: 'self', href: '/opds/v2/keep', type: JSON2 }],
						publications: LIBRARY[0].books.slice(0, 2).map(pub)
					},
					{
						metadata: { title: 'Latest Books' },
						links: [{ rel: 'self', href: '/opds/v2/latest', type: JSON2 }],
						publications: LIBRARY.flatMap((s) => s.books).map(pub)
					}
				]
			})
		);
	if (path === '/series')
		return send(
			200,
			JSON2,
			JSON.stringify({
				metadata: { title: 'Browse', numberOfItems: LIBRARY.length },
				links: links('/opds/v2/series'),
				navigation: LIBRARY.map((s) => ({
					title: s.title,
					href: `/opds/v2/series/${s.id}`,
					type: JSON2,
					properties: { numberOfItems: s.books.length }
				}))
			})
		);
	if (path === '/libraries')
		return send(
			200,
			JSON2,
			JSON.stringify({
				metadata: { title: 'Libraries' },
				links: links('/opds/v2/libraries'),
				navigation: [...new Set(LIBRARY.map((s) => s.library))].map((l) => ({
					title: l,
					href: `/opds/v2/series?library=${l}`,
					type: JSON2
				}))
			})
		);
	if (path === '/keep' || path === '/latest')
		return send(
			200,
			JSON2,
			JSON.stringify({
				metadata: { title: path.slice(1) },
				links: links(`/opds/v2${path}`),
				publications: LIBRARY.flatMap((s) => s.books).map(pub)
			})
		);
	if (path === '/search') {
		const q = (url.searchParams.get('query') ?? '').toLowerCase();
		return send(
			200,
			JSON2,
			JSON.stringify({
				metadata: { title: 'Search' },
				links: links('/opds/v2/search'),
				navigation: LIBRARY.filter((s) => s.title.toLowerCase().includes(q)).map((s) => ({
					title: s.title,
					href: `/opds/v2/series/${s.id}`,
					type: JSON2
				}))
			})
		);
	}
	let m = /^\/series\/(s\d)$/.exec(path);
	if (m) {
		const s = LIBRARY.find((x) => x.id === m![1]);
		if (!s) return send(404, 'text/plain', 'no series');
		return send(
			200,
			JSON2,
			JSON.stringify({
				metadata: { title: s.title, numberOfItems: s.books.length },
				links: links(path),
				publications: s.books.map(pub)
			})
		);
	}
	m = /^\/books\/([^/]+)\/manifest$/.exec(path);
	if (m) {
		const b = bookById(m[1]);
		if (!b) return send(404, 'text/plain', 'no book');
		return send(
			200,
			'application/divina+json',
			JSON.stringify({
				metadata: { title: b.title },
				readingOrder: Array.from({ length: b.pages }, (_, i) => ({
					href: `/opds/v2/books/${b.id}/pages/${i + 1}?contentNegotiation=false`,
					type: 'image/png',
					width: 800,
					height: 1136
				}))
			})
		);
	}
	send(404, 'text/plain', 'not here');
}
