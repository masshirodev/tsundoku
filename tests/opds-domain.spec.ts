/**
 * OPDS's pure half (src/lib/opds/; doc/OPDS.md): the address a reader types
 * and where a catalog is looked for, formats and how each book is read, both
 * feed versions read into one shape, the tabs a root offers, sign-ins, and
 * CHECK against the fake servers (tests/helpers/opds-server.ts), each shaped
 * as Komga, Kavita and Calibre-Web shape their catalogs.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
	CATALOG_PATHS,
	catalogTries,
	endsIn,
	hostPort,
	kavitaKey,
	maskKey,
	parseAddress,
	schemesOf,
	type Address
} from '$lib/opds/address';
import { formatName, formatOf, howRead, sizeName, type BookFile } from '$lib/opds/formats';
import {
	manifestPages,
	NotOpds,
	parseAtom,
	parseFeed,
	parseOpds2,
	parseOpenSearch,
	pseAddress,
	searchAddress
} from '$lib/opds/feed';
import { homeRows, tabAt, tabsOf } from '$lib/opds/tabs';
import { authHeaders, secretsOf, signInFrom, signInLine } from '$lib/opds/auth';
import { checkServer, defaultName, isRefusal, serverKind, type Fetch } from '$lib/opds/check';
import {
	KAVITA_KEY,
	OPDS_API_KEY,
	OPDS_PASSWORD,
	OPDS_USER,
	startOpdsServer,
	type OpdsServer
} from './helpers/opds-server';

const addr = (t: string) => parseAddress(t) as Address;

describe('the address', () => {
	it('takes a host and port, and tries https then http', () => {
		const a = addr('nas.lan:25600');
		expect(a).toMatchObject({ host: 'nas.lan', port: '25600', scheme: null, path: '', key: null });
		expect(hostPort(a)).toBe('nas.lan:25600');
		expect(schemesOf(a)).toEqual(['https', 'http']);
		expect(catalogTries(a, 'http')).toEqual(CATALOG_PATHS.map((p) => `http://nas.lan:25600${p}`));
	});
	it('keeps a typed scheme, and a server behind a path of its own', () => {
		const a = addr('http://192.168.1.20/komga/');
		expect(schemesOf(a)).toEqual(['http']);
		expect(catalogTries(a, 'http')).toEqual([
			'http://192.168.1.20/komga',
			...CATALOG_PATHS.map((p) => `http://192.168.1.20/komga${p}`)
		]);
	});
	it('tries a whole catalog address as it is, and only that', () => {
		expect(catalogTries(addr('https://books.example.net/opds'), 'https')).toEqual([
			'https://books.example.net/opds'
		]);
		expect(catalogTries(addr('nas.lan:25600/opds/v1.2/catalog'), 'http')).toEqual([
			'http://nas.lan:25600/opds/v1.2/catalog'
		]);
	});
	it("finds Kavita's key in its address, and shows it by its last four", () => {
		const a = addr(`https://kavita.example.net/api/opds/${KAVITA_KEY}`);
		expect(a.key).toBe(KAVITA_KEY);
		expect(catalogTries(a, 'https')).toEqual([`https://kavita.example.net/api/opds/${KAVITA_KEY}`]);
		expect(maskKey(`https://kavita.example.net/api/opds/${KAVITA_KEY}/series/2`, a.key)).toBe(
			'https://kavita.example.net/api/opds/••••c0de/series/2'
		);
		expect(kavitaKey('/api/opds', new URLSearchParams('apiKey=abcdef123456'))).toBe('abcdef123456');
		expect(maskKey('https://x/', null)).toBe('https://x/');
		expect(maskKey('https://x/ab', 'ab')).toBe('https://x/ab');
		expect(endsIn('abcdef9c1e')).toBe('9c1e');
	});
	it('refuses what is not an address of a server', () => {
		expect(parseAddress('  ')).toBe('empty');
		expect(parseAddress('ftp://nas.lan')).toBe('scheme');
		expect(parseAddress('file:///etc')).toBe('scheme');
		expect(parseAddress('mailto:x@y')).toBe('scheme');
		expect(parseAddress('http://ana:pw@nas.lan')).toBe('credentials');
		expect(parseAddress('http://[nope')).toBe('unreadable');
		expect(addr('[fd00::1]:8080')).toMatchObject({ host: '[fd00::1]', port: '8080' });
	});
});

describe('formats', () => {
	const f = (format: BookFile['format'], size: number | null = null): BookFile => ({
		href: `https://x/${format}`,
		type: '',
		format,
		size
	});
	it('reads a format from its type, its address, or its title', () => {
		expect(formatOf('application/vnd.comicbook+zip')).toBe('cbz');
		expect(formatOf('application/zip; charset=binary')).toBe('cbz');
		expect(formatOf('application/x-cbr')).toBe('cbr');
		expect(formatOf('application/pdf')).toBe('pdf');
		expect(formatOf('application/epub+zip')).toBe('epub');
		expect(formatOf('application/x-cb7')).toBe('cb7');
		expect(formatOf('application/octet-stream', 'https://x/b/Vol%201.cbr?t=1')).toBe('cbr');
		expect(formatOf('', 'https://cw/opds/download/12/cbz/')).toBe('cbz');
		expect(formatOf('application/octet-stream', 'https://cw/get/12', 'PDF')).toBe('pdf');
		expect(formatOf('application/octet-stream', 'https://cw/get/12', 'MOBI')).toBe('other');
		expect(formatName('other')).toBe('FILE');
		expect(formatName('cbz')).toBe('CBZ');
	});
	it('reads a streamed book page by page, whatever its file', () => {
		const stream = { kind: 'pse' as const, href: 'x/{pageNumber}', count: 3, lastRead: null };
		expect(howRead({ files: [f('cbz')], stream })).toEqual({
			way: 'pages',
			format: 'cbz',
			pictures: false
		});
		// Any file but a CBZ reads because its pages are pictures, and the row says so.
		for (const format of ['cbr', 'cb7', 'pdf', 'epub'] as const)
			expect(howRead({ files: [f(format)], stream })).toEqual({
				way: 'pages',
				format,
				pictures: true
			});
		expect(howRead({ files: [f('other')], stream })).toEqual({
			way: 'pages',
			format: 'other',
			pictures: false
		});
		expect(howRead({ files: [], stream })).toEqual({ way: 'pages', format: null, pictures: false });
	});
	it('downloads a CBZ, a CBR, a 7z or a PDF sent whole, the first of them in that order, and names an EPUB NOT READ YET', () => {
		for (const format of ['cbz', 'cbr', 'cb7', 'pdf'] as const)
			expect(howRead({ files: [f(format)], stream: null })).toMatchObject({
				way: 'file',
				file: { format },
				others: []
			});
		// Of several, the order of preference decides, never the feed's order.
		expect(howRead({ files: [f('pdf'), f('cbz')], stream: null })).toMatchObject({
			way: 'file',
			file: { format: 'cbz' },
			others: ['pdf']
		});
		expect(howRead({ files: [f('pdf'), f('cbr')], stream: null })).toMatchObject({
			way: 'file',
			file: { format: 'cbr' },
			others: ['pdf']
		});
		expect(howRead({ files: [f('epub'), f('pdf')], stream: null })).toMatchObject({
			way: 'file',
			file: { format: 'pdf' },
			others: ['epub']
		});
		expect(howRead({ files: [f('epub')], stream: null })).toEqual({ way: 'none', format: 'epub' });
		expect(howRead({ files: [f('other')], stream: null })).toEqual({
			way: 'none',
			format: 'other'
		});
	});
	it('writes sizes as the rows do', () => {
		expect(sizeName(182_000_000)).toBe('182 MB');
		expect(sizeName(4_100_000)).toBe('4.1 MB');
		expect(sizeName(2_400_000_000)).toBe('2.4 GB');
		expect(sizeName(12_400_000_000)).toBe('12.4 GB');
		expect(sizeName(40_000)).toBe('40 KB');
	});
});

describe('sign-in', () => {
	it('sends a name and password as Basic, a key as X-API-Key, nothing for none', () => {
		expect(authHeaders({ kind: 'basic', user: 'ana', password: 'pä' })).toEqual({
			Authorization: `Basic ${Buffer.from('ana:pä').toString('base64')}`
		});
		expect(authHeaders({ kind: 'key', key: 'k1' })).toEqual({ 'X-API-Key': 'k1' });
		expect(authHeaders({ kind: 'none' })).toEqual({});
	});
	it('names a sign-in without ever showing a password or a whole key', () => {
		expect(signInLine({ kind: 'basic', user: 'ana', password: 'secret' })).toEqual({
			kind: 'basic',
			who: 'ana'
		});
		expect(signInLine({ kind: 'key', key: 'abcdefa41f' })).toEqual({ kind: 'key', who: 'a41f' });
		expect(signInLine({ kind: 'none' })).toEqual({ kind: 'none', who: '' });
	});
	it('reads a form, and says what is missing', () => {
		expect(signInFrom('basic', ' ana ', 'pw')).toEqual({
			kind: 'basic',
			user: 'ana',
			password: 'pw'
		});
		expect(signInFrom('basic', '', 'pw')).toBe('no-name');
		expect(signInFrom('basic', 'ana', '')).toBe('no-password');
		expect(signInFrom('key', '', ' k ')).toEqual({ kind: 'key', key: 'k' });
		expect(signInFrom('key', '', '  ')).toBe('no-key');
	});
	it('lists every secret a sign-in holds, the header it makes included', () => {
		expect(secretsOf({ kind: 'basic', user: 'a', password: 'p' })).toEqual([
			'p',
			`Basic ${btoa('a:p')}`
		]);
		expect(secretsOf({ kind: 'key', key: 'k' })).toEqual(['k']);
		expect(secretsOf({ kind: 'none' })).toEqual([]);
	});
});

describe('feeds', () => {
	let komga: OpdsServer;
	let kavita: OpdsServer;
	let calibre: OpdsServer;
	const basic = { Authorization: `Basic ${btoa(`${OPDS_USER}:${OPDS_PASSWORD}`)}` };
	const get = async (url: string, headers: Record<string, string> = basic) => {
		const res = await fetch(url, { headers });
		return parseFeed(await res.text(), url, res.headers.get('content-type') ?? '');
	};
	beforeAll(async () => {
		[komga, kavita, calibre] = await Promise.all([
			startOpdsServer({ flavour: 'komga' }),
			startOpdsServer({ flavour: 'kavita' }),
			startOpdsServer({ flavour: 'calibre' })
		]);
	});
	afterAll(async () => {
		await Promise.all([komga.close(), kavita.close(), calibre.close()]);
	});

	it("reads Komga's 1.2 root as navigation, with tabs and a search description", async () => {
		const root = await get(`${komga.url}/opds/v1.2/catalog`);
		expect(root.version).toBe('1.2');
		expect(root.title).toBe('Komga OPDS catalog');
		expect(root.books).toEqual([]);
		expect(root.nav.map((n) => n.title)).toEqual([
			'Keep Reading',
			'On Deck',
			'All series',
			'Latest books',
			'All libraries'
		]);
		expect(root.search).toEqual({ kind: 'description', href: `${komga.url}/opds/v1.2/x/search` });
		const tabs = tabsOf(root);
		expect(tabs.map((t) => t.id)).toEqual(['keep', 'deck', 'latest', 'series']);
		expect(homeRows(root, tabs).map((n) => n.title)).toEqual(['All libraries']);
		expect(tabAt(tabs, `${komga.url}/opds/v1.2/x/latest`)).toBe('latest');
		expect(tabAt(tabs, 'nope')).toBeNull();
	});

	it('reads a 1.2 series as books, each with its files, its pages and its cover', async () => {
		const feed = await get(`${komga.url}/opds/v1.2/x/series-s1`);
		expect(feed.nav).toEqual([]);
		expect(feed.books).toHaveLength(3);
		const [b] = feed.books;
		expect(b).toMatchObject({
			id: 'urn:fake:b11',
			title: 'Lantern Harbor Vol. 01',
			authors: ['Mio Sakuraba'],
			summary: 'A book of Lantern Harbor.',
			cover: `${komga.url}/opds/v1.2/books/b11/pages/0`,
			stream: {
				kind: 'pse',
				href: `${komga.url}/opds/v1.2/books/b11/pages/{pageNumber}`,
				count: 4,
				lastRead: null
			}
		});
		expect(b.files[0]).toMatchObject({
			format: 'cbz',
			href: `${komga.url}/opds/v1.2/books/b11/file/cbz`
		});
		expect(b.files[0].size).toBeGreaterThan(0);
		expect(b.updated).toBe(Date.parse('2026-11-01T10:00:00Z'));
		expect(howRead(feed.books[2])).toMatchObject({ way: 'pages', format: 'cbr', pictures: true });
	});

	it('pages on with next, and counts a navigation link when the feed does', async () => {
		const page = await get(`${komga.url}/opds/v1.2/x/series`);
		expect(page.nav).toHaveLength(2);
		expect(page.next).toBe(`${komga.url}/opds/v1.2/x/series?page=1`);
		const libs = await get(`${komga.url}/opds/v1.2/x/libraries`);
		expect(libs.nav.map((n) => [n.title, n.count])).toEqual([
			['Manga', 2],
			['Comics', 1]
		]);
	});

	it("reads Komga's 2.0 root: groups of books, navigation, a templated search", async () => {
		const root = await get(`${komga.url}/opds/v2/catalog`);
		expect(root.version).toBe('2.0');
		expect(root.nav.map((n) => n.title)).toEqual(['Browse', 'Libraries']);
		expect(root.groups.map((g) => [g.title, g.count, g.books.length])).toEqual([
			['Keep Reading', 2, 2],
			['Latest Books', null, 9]
		]);
		expect(root.search).toEqual({
			kind: 'template',
			template: `${komga.url}/opds/v2/search{?query}`
		});
		const book = root.groups[0].books[0];
		expect(book).toMatchObject({
			title: 'Lantern Harbor Vol. 01',
			series: { title: 'Lantern Harbor', href: `${komga.url}/opds/v2/series/s1`, position: 1 },
			stream: { kind: 'manifest', href: `${komga.url}/opds/v2/books/b11/manifest`, count: 4 }
		});
		expect(tabsOf(root).map((t) => [t.id, t.title])).toEqual([
			['keep', 'Keep Reading'],
			['latest', 'Latest Books'],
			['series', 'Browse']
		]);
		const res = await fetch(`${komga.url}/opds/v2/books/b11/manifest`, { headers: basic });
		expect(manifestPages(await res.json(), `${komga.url}/opds/v2/books/b11/manifest`)).toEqual(
			[1, 2, 3, 4].map((n) => `${komga.url}/opds/v2/books/b11/pages/${n}?contentNegotiation=false`)
		);
	});

	it("reads Kavita's feeds under its key, and Calibre-Web's whole files and direct search", async () => {
		const root = await get(kavita.url, {});
		expect(tabsOf(root).map((t) => t.id)).toEqual(['deck', 'latest']);
		const series = await get(`${kavita.url}/x/series-s2`, {});
		expect(series.books[0].stream?.href).toBe(`${kavita.url}/books/b21/pages/{pageNumber}`);

		const cw = await get(`${calibre.url}/opds`);
		expect(cw.search).toEqual({
			kind: 'template',
			template: `${calibre.url}/opds/x/search/{searchTerms}`
		});
		expect(tabsOf(cw).map((t) => t.id)).toEqual(['latest', 'series']);
		const orchard = await get(`${calibre.url}/opds/x/series-s3`);
		expect(orchard.books.map((b) => howRead(b).way)).toEqual(['file', 'file', 'file', 'none']);
		expect(howRead(orchard.books[1])).toMatchObject({ file: { format: 'cbr' }, others: [] });
		expect(howRead(orchard.books[2])).toMatchObject({ file: { format: 'cbz' }, others: ['pdf'] });
		// An EPUB sent whole: listed, NOT READ YET, straight from the feed.
		expect(howRead(orchard.books[3])).toMatchObject({ way: 'none', format: 'epub' });
	});

	it('finds the template in an OpenSearch description', async () => {
		const res = await fetch(`${komga.url}/opds/v1.2/x/search`, { headers: basic });
		const t = parseOpenSearch(await res.text(), `${komga.url}/opds/v1.2/x/search`);
		expect(t).toBe(`${komga.url}/opds/v1.2/x/find?q={searchTerms}`);
		expect(searchAddress(t!, 'paper comet')).toBe(`${komga.url}/opds/v1.2/x/find?q=paper%20comet`);
		const hits = await get(searchAddress(t!, 'comet'));
		expect(hits.nav.map((n) => n.title)).toEqual(['Paper Comet']);
		expect(parseOpenSearch('<x/>', 'https://a/')).toBeNull();
	});
});

describe('reading what is not a feed', () => {
	it('names a web page by its title', () => {
		expect(() =>
			parseFeed('<!doctype html><html><head><title>Synology</title></head></html>', 'https://x/')
		).toThrow(NotOpds);
		try {
			parseAtom(
				'<?xml version="1.0"?>\n<!DOCTYPE html><html><head><title> My  NAS </title></head></html>',
				'https://x/'
			);
		} catch (e) {
			expect((e as NotOpds).pageTitle).toBe('My NAS');
		}
		try {
			parseAtom('<html><body>no title</body></html>', 'https://x/');
		} catch (e) {
			expect((e as NotOpds).pageTitle).toBeNull();
		}
	});
	it('refuses JSON that is not OPDS 2.0, XML that is not a feed, and anything else', () => {
		expect(() => parseFeed('{"hello":1}', 'https://x/')).toThrow(/not an OPDS 2.0 feed/);
		expect(() => parseFeed('{nope', 'https://x/', 'application/opds+json')).toThrow(/not JSON/);
		expect(() => parseFeed('<rss/>', 'https://x/')).toThrow(/not a feed/);
		expect(() => parseFeed('plain words', 'https://x/')).toThrow(/neither/);
		expect(() => parseOpds2([], 'https://x/')).toThrow(NotOpds);
	});
	it('skips an entry that is neither a book nor a link, and a link with no address', () => {
		const feed = parseAtom(
			`<feed xmlns="http://www.w3.org/2005/Atom"><title>T</title>
			<entry><title>Only words</title></entry>
			<entry><title>Bad</title><link rel="subsection"/></entry>
			<entry><title>An author</title><link href="a" type="text/html"/></entry></feed>`,
			'https://x/feed'
		);
		expect(feed.nav).toEqual([]);
		expect(feed.books).toEqual([]);
	});
	it('reads what servers vary: a series named in Calibre terms, a PSE count of 0, 2.0 links and sizes', () => {
		const feed = parseAtom(
			`<feed xmlns="http://www.w3.org/2005/Atom" xmlns:p="http://vaemendis.net/opds-pse/ns" xmlns:calibre="http://calibre.kovidgoyal.net/2009/metadata">
			<title>T</title>
			<entry><title>B</title><id>i1</id><calibre:series>Moss Line</calibre:series><calibre:series_index>2</calibre:series_index>
			<link rel="http://opds-spec.org/acquisition/open-access" href="f.cbz" type="application/zip" length="99"/>
			<link rel="http://vaemendis.net/opds-pse/stream" href="p/{pageNumber}" type="image/jpeg" p:count="0"/></entry></feed>`,
			'https://x/feed'
		);
		expect(feed.books[0]).toMatchObject({
			series: { title: 'Moss Line', href: null, position: 2 },
			stream: null,
			files: [{ href: 'https://x/f.cbz', size: 99, format: 'cbz' }]
		});
		const two = parseOpds2(
			{
				metadata: { title: 'T', numberOfItems: '12' },
				links: [{ rel: 'search', href: '/osd', type: 'application/opensearchdescription+xml' }],
				publications: [
					{
						metadata: {
							title: 'P',
							author: [{ name: 'A' }, 'B'],
							belongsTo: { series: 'Plain' },
							published: '2020-01-01'
						},
						links: [
							{
								rel: 'acquisition',
								href: '/f.cbz',
								type: 'application/zip',
								properties: { size: 7 }
							}
						]
					},
					{ metadata: { title: 'No files' }, links: [] },
					'not an object'
				]
			},
			'https://x/feed'
		);
		expect(two.total).toBe(12);
		expect(two.search).toEqual({ kind: 'description', href: 'https://x/osd' });
		expect(two.books).toHaveLength(1);
		expect(two.books[0]).toMatchObject({
			authors: ['A', 'B'],
			series: { title: 'Plain', href: null },
			files: [{ size: 7 }],
			updated: Date.parse('2020-01-01')
		});
	});
	it('makes page and search addresses', () => {
		expect(pseAddress('https://x/p?page={pageNumber}&w={maxWidth}', 0)).toBe(
			'https://x/p?page=0&w=2400'
		);
		expect(searchAddress('https://x/s{?query}', 'a b')).toBe('https://x/s?query=a%20b');
		expect(searchAddress('https://x/s?x=1{&query}', 'a')).toBe('https://x/s?x=1&query=a');
		expect(searchAddress('https://x/s/{query}{?page}', 'a')).toBe('https://x/s/a');
		expect(
			manifestPages(
				{
					readingOrder: [
						{ href: 'a.png', type: 'image/png' },
						{ href: 'c.xhtml', type: 'application/xhtml+xml' }
					]
				},
				'https://x/m'
			)
		).toEqual(['https://x/a.png']);
		expect(manifestPages(null, 'https://x/m')).toEqual([]);
	});
});

describe('CHECK', () => {
	let komga: OpdsServer;
	let kavita: OpdsServer;
	let calibre: OpdsServer;
	let open: OpdsServer;
	beforeAll(async () => {
		[komga, kavita, calibre, open] = await Promise.all([
			startOpdsServer({ flavour: 'komga' }),
			startOpdsServer({ flavour: 'kavita' }),
			startOpdsServer({ flavour: 'calibre' }),
			startOpdsServer({ flavour: 'calibre', auth: false })
		]);
	});
	afterAll(async () => {
		await Promise.all([komga.close(), kavita.close(), calibre.close(), open.close()]);
	});
	const realFetch: Fetch = (url, init) => fetch(url, init);
	const hp = (s: OpdsServer) => new URL(s.url).host;

	it('asks for a sign-in only when the server answers 401, and names the server by its address', async () => {
		const r = await checkServer(addr(hp(komga)), realFetch);
		expect(r).toEqual({
			kind: 'sign-in',
			catalog: `${komga.url}/opds/v2/catalog`,
			scheme: 'http',
			server: 'komga',
			refused: false
		});
		// https was tried first, and failed to connect, so nothing more was asked there.
		const wrong = await checkServer(addr(hp(komga)), realFetch, {
			kind: 'basic',
			user: 'ana',
			password: 'no'
		});
		expect(wrong).toMatchObject({ kind: 'sign-in', refused: true });
	});

	it('finds Komga with a name and password, or an API key: 2.0 preferred, pages one by one', async () => {
		const r = await checkServer(addr(hp(komga)), realFetch, {
			kind: 'basic',
			user: OPDS_USER,
			password: OPDS_PASSWORD
		});
		expect(r).toMatchObject({
			kind: 'found',
			catalog: `${komga.url}/opds/v2/catalog`,
			version: '2.0',
			versions: ['2.0', '1.2'],
			server: 'komga',
			name: 'Komga',
			search: true,
			pages: true,
			libraries: 2,
			series: 3
		});
		const key = await checkServer(addr(hp(komga)), realFetch, { kind: 'key', key: OPDS_API_KEY });
		expect(key.kind).toBe('found');
		const sent = komga.requests.filter((q) => q.headers['x-api-key'] === OPDS_API_KEY);
		expect(sent.length).toBeGreaterThan(0);
	});

	it('finds Kavita by the key in its address, with no sign-in asked', async () => {
		const r = await checkServer(addr(kavita.url), realFetch);
		expect(r).toMatchObject({
			kind: 'found',
			version: '1.2',
			server: 'kavita',
			name: 'Kavita',
			pages: true,
			libraries: 2
		});
	});

	it('finds Calibre-Web at /opds, files only', async () => {
		const r = await checkServer(addr(hp(open)), realFetch);
		expect(r).toMatchObject({
			kind: 'found',
			catalog: `${open.url}/opds`,
			server: 'calibre-web',
			name: 'Calibre-Web',
			pages: false,
			series: null
		});
		expect(await checkServer(addr(hp(calibre)), realFetch)).toMatchObject({
			kind: 'sign-in',
			server: 'calibre-web'
		});
	});

	it('says a web page is not a catalog, naming it, and a host that never answers', async () => {
		const r = await checkServer(addr(`${hp(open)}/index.html`), realFetch);
		expect(r).toEqual({ kind: 'not-opds', scheme: 'http', pageTitle: 'A Home Server' });
		const gone = await checkServer(addr('127.0.0.1:1'), realFetch);
		expect(gone.kind).toBe('no-answer');
	});

	it("passes the fetcher's refusal of the reader's own network on as it is", async () => {
		const refusing: Fetch = async () => {
			throw new Error(
				'refused: nas.lan is on your own network; allow it in the fetcher’s options to reach it'
			);
		};
		expect(await checkServer(addr('nas.lan:25600'), refusing)).toMatchObject({ kind: 'refused' });
		expect(isRefusal(new Error('refused: x'))).toBe(true);
		expect(isRefusal('network error')).toBe(false);
	});

	it('names a server by what it is, its title, or its host', () => {
		expect(serverKind('https://x/opds/v2/catalog')).toBe('komga');
		expect(serverKind('https://x/api/opds/k')).toBe('kavita');
		expect(serverKind('https://x/opds')).toBe('calibre-web');
		expect(serverKind('not a url', 'My Kavita')).toBe('kavita');
		expect(serverKind('https://x/feed')).toBeNull();
		expect(defaultName('https://x/feed', ' The Stacks ')).toBe('The Stacks');
		expect(defaultName('https://shelf.example/feed', '')).toBe('shelf.example');
	});
});
