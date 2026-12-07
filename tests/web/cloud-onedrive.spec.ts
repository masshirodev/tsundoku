/**
 * OneDrive, on Dropbox's browse screen (src/lib/web/cloud/onedrive.ts;
 * doc/WEB-CLOUD.md, "Dropbox and OneDrive"): Microsoft Graph's listing
 * followed past a page and walked a level at a time, an item by id, where an
 * item is from its parent's path, who signed in, and a file's bytes read
 * from its download address with no token, the address asked for again once
 * it stops working. Graph is a fake `fetch` over a small tree; the titles are
 * invented.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { GRAPH, forgetAddresses, onedrive, onedriveBrowse, pathOf } from '$lib/web/cloud/onedrive';
import { browseOf, clientOf } from '$lib/web/cloud/client';
import { emptyKept } from '$lib/web/cloud/kept';

type Item = { id: string; path: string; size?: number };

const TREE: Item[] = [
	{ id: 'B', path: '/Books' },
	{ id: 'S', path: '/Books/Series A' },
	{ id: 's1', path: '/Books/Series A/v01.cbz', size: 10 },
	{ id: 'X', path: '/Books/Series A/Extras' },
	{ id: 'x1', path: '/Books/Series A/Extras/v01.5.cbz', size: 4 },
	{ id: 'l', path: '/Loose One.cbz', size: 6 },
	{ id: 'p', path: '/Paper.cbz', size: 6 }
];

/** Graph over `items`; the top answers a page at a time, and a download address dies when told. */
function fakeGraph(items: Item[]) {
	const asked: { url: string; auth: string | null; range: string | null }[] = [];
	const dead = new Set<string>();
	let issued = 0;
	const parentOf = (p: string) => p.slice(0, p.lastIndexOf('/'));
	const graphItem = (i: Item) => ({
		id: i.id,
		name: i.path.slice(i.path.lastIndexOf('/') + 1),
		...(i.size === undefined ? { folder: { childCount: 1 } } : { file: {}, size: i.size }),
		lastModifiedDateTime: '2024-01-02T00:00:00Z',
		parentReference: {
			path: `/drive/root:${encodeURI(parentOf(i.path))}`
		}
	});
	const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });
	const f = async (url: string, init: RequestInit = {}) => {
		const h = (init.headers ?? {}) as Record<string, string>;
		asked.push({ url, auth: h.authorization ?? null, range: h.range ?? null });
		if (url.startsWith('https://dl.example/')) {
			const [id, n] = url.slice('https://dl.example/'.length).split('/');
			if (dead.has(n!)) return new Response('', { status: 403 });
			const i = items.find((x) => x.id === id);
			const bytes = new Uint8Array(i?.size ?? 0).map((_, k) => k);
			const m = /bytes=(\d+)-(\d+)/.exec(h.range ?? '');
			return m
				? new Response(bytes.subarray(Number(m[1]), Number(m[2]) + 1), { status: 206 })
				: new Response(bytes);
		}
		const u = new URL(url);
		if (u.pathname === '/v1.0/me') return json({ userPrincipalName: 'reader@example.com' });
		const page = Number(u.searchParams.get('page') ?? 0);
		const kids = (folder: string) =>
			items.filter((x) => parentOf(x.path) === folder).map(graphItem);
		const paged = (all: unknown[], base: string) =>
			json({
				value: all.slice(page, page + 1),
				...(page + 1 < all.length ? { '@odata.nextLink': `${base}&page=${page + 1}` } : {})
			});
		if (u.pathname === '/v1.0/me/drive/root/children')
			return paged(kids(''), `${GRAPH}/me/drive/root/children?x=1`);
		const m = /^\/v1\.0\/me\/drive\/items\/([^/]+)(\/children)?$/.exec(u.pathname);
		const i = m && items.find((x) => x.id === decodeURIComponent(m[1]!));
		if (!i) return json({ error: { code: 'itemNotFound' } }, 404);
		if (m[2]) return json({ value: kids(i.path) });
		if (u.searchParams.get('$select')?.includes('downloadUrl'))
			return json({
				id: i.id,
				'@microsoft.graph.downloadUrl': `https://dl.example/${i.id}/${++issued}`
			});
		return json(graphItem(i));
	};
	return { f, asked, dead, issued: () => issued };
}

beforeEach(() => forgetAddresses());

describe('Microsoft Graph', () => {
	it('names who signed in', async () => {
		const g = fakeGraph(TREE);
		expect(await onedrive.account(g.f, 't')).toBe('reader@example.com');
		expect(g.asked[0]!.auth).toBe('Bearer t');
	});

	it('places an item by its parent’s path', () => {
		expect(
			pathOf({
				id: 'a',
				name: 'v01.cbz',
				parentReference: { path: '/drive/root:/Books/S%C3%A9rie' }
			})
		).toBe('/Books/Série/v01.cbz');
		expect(pathOf({ id: 'a', name: 'Top', parentReference: { path: '/drive/root:' } })).toBe(
			'/Top'
		);
		expect(pathOf({ id: 'a', name: 'Odd' })).toBe('/Odd');
	});

	it('lists the top past its pages, and walks a folder whole a level at a time', async () => {
		const g = fakeGraph(TREE);
		const top = await onedriveBrowse.list(g.f, 't', null, false);
		expect(top.map((e) => e.name)).toEqual(['Books', 'Loose One.cbz', 'Paper.cbz']);
		expect(g.asked).toHaveLength(3);
		const deep = await onedriveBrowse.list(g.f, 't', 'B', true);
		expect(deep.map((e) => e.path)).toEqual([
			'/Books/Series A',
			'/Books/Series A/v01.cbz',
			'/Books/Series A/Extras',
			'/Books/Series A/Extras/v01.5.cbz'
		]);
		expect(deep.find((e) => e.id === 's1')).toMatchObject({ folder: false, size: 10 });
	});

	it('asks for an item by id, and says one that isn’t there as nothing', async () => {
		const g = fakeGraph(TREE);
		expect(await onedriveBrowse.stat(g.f, 't', 'S')).toMatchObject({
			folder: true,
			path: '/Books/Series A'
		});
		expect(await onedriveBrowse.stat(g.f, 't', 'none')).toBeNull();
	});

	it('reads from the download address with no token, keeping the address a while', async () => {
		const g = fakeGraph(TREE);
		const file = { id: 's1', path: '', size: 10, mtime: 0 };
		expect([...(await onedrive.read(g.f, 't', file, 2, 5))]).toEqual([2, 3, 4]);
		expect([...(await onedrive.read(g.f, 't', file, 0, 2))]).toEqual([0, 1]);
		const reads = g.asked.filter((a) => a.url.startsWith('https://dl.example/'));
		expect(reads.map((r) => r.auth)).toEqual([null, null]);
		expect(reads.map((r) => r.range)).toEqual(['bytes=2-4', 'bytes=0-1']);
		expect(g.issued()).toBe(1);
		const whole = await onedrive.download(g.f, 't', file);
		expect((await whole.arrayBuffer()).byteLength).toBe(10);
	});

	it('asks for the address again once it stops working, and says a file gone', async () => {
		const g = fakeGraph(TREE);
		const file = { id: 's1', path: '', size: 10, mtime: 0 };
		await onedrive.read(g.f, 't', file, 0, 1);
		g.dead.add('1');
		expect([...(await onedrive.read(g.f, 't', file, 1, 2))]).toEqual([1]);
		expect(g.issued()).toBe(2);
		await expect(
			onedrive.read(g.f, 't', { id: 'gone', path: '', size: 1, mtime: 0 }, 0, 1)
		).rejects.toMatchObject({ kind: 'gone' });
		g.dead.add('2');
		g.dead.add('3');
		await expect(onedrive.read(g.f, 't', file, 0, 1)).rejects.toMatchObject({ kind: 'failed' });
	});

	it('is the client and the browse of the service', () => {
		expect(clientOf('onedrive')).toBe(onedrive);
		expect(browseOf('onedrive')).toBe(onedriveBrowse);
	});

	it('makes a choice into files and RESCANs it as Dropbox’s are', async () => {
		const g = fakeGraph(TREE);
		const kept = {
			...emptyKept('onedrive'),
			folders: [{ id: 'S', path: '/Books/Series A', name: 'Series A' }],
			chosen: [{ id: 'l', path: '/Loose One.cbz', name: 'Loose One.cbz', size: 6, mtime: 0 }]
		};
		const r = await onedrive.relist(g.f, 't', kept);
		expect(r.files.map((f) => f.path)).toEqual([
			'Loose One.cbz',
			'Series A/Extras/v01.5.cbz',
			'Series A/v01.cbz'
		]);
	});
});
