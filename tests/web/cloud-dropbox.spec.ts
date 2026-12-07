/**
 * Dropbox, browsed in tsundoku's look (src/lib/web/cloud/dropbox.ts,
 * browse.ts; doc/WEB-CLOUD.md, "Dropbox and OneDrive"): a listing followed
 * past its first page, an item asked for by id, ranged reads with the
 * argument in a header-safe `Dropbox-API-Arg`, who signed in, and what a
 * reader's choice becomes under `/cloud/dropbox`, at the first read and at
 * each RESCAN (a new volume in a chosen folder, a file gone, a folder gone).
 * Dropbox's API is a fake `fetch` over a small tree; the titles are invented.
 */
import { describe, expect, it } from 'vitest';
import {
	DROPBOX_API,
	DROPBOX_CONTENT,
	dropbox,
	dropboxBrowse,
	headerJson
} from '$lib/web/cloud/dropbox';
import {
	countOf,
	filesOfFolder,
	ordered,
	shown,
	under,
	type BrowseEntry
} from '$lib/web/cloud/browse';
import { browseOf, clientOf } from '$lib/web/cloud/client';
import { emptyKept, type CloudKept } from '$lib/web/cloud/kept';
import { CloudError } from '$lib/web/cloud/http';

type Item = { id: string; path: string; size?: number };

/** A Dropbox over `items`, recording what was asked; the top lists one entry a page. */
function fakeDropbox(items: Item[]) {
	const asked: { url: string; headers: Record<string, string>; body: unknown }[] = [];
	const entry = (i: Item) => ({
		'.tag': i.size === undefined ? 'folder' : 'file',
		id: i.id,
		name: i.path.slice(i.path.lastIndexOf('/') + 1),
		path_display: i.path,
		...(i.size === undefined ? {} : { size: i.size, server_modified: '2024-01-02T00:00:00Z' })
	});
	const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });
	const f = async (url: string, init: RequestInit = {}) => {
		const headers = init.headers as Record<string, string>;
		const body = init.body ? JSON.parse(String(init.body)) : null;
		asked.push({ url, headers, body });
		if (url === `${DROPBOX_API}/users/get_current_account`)
			return json({ email: 'reader@example.com' });
		if (url === `${DROPBOX_API}/files/get_metadata`) {
			const i = items.find((x) => x.id === body.path);
			return i ? json(entry(i)) : json({ error_summary: 'path/not_found/..' }, 409);
		}
		if (url.startsWith(`${DROPBOX_API}/files/list_folder`)) {
			const [at, deep, page] = body.cursor
				? String(body.cursor).split('|')
				: [body.path, body.recursive ? '1' : '0', '0'];
			const root = at === '' ? '' : items.find((x) => x.id === at)?.path;
			const all = items.filter(
				(x) =>
					x.path.startsWith(`${root}/`) &&
					(deep === '1' || !x.path.slice(String(root).length + 1).includes('/'))
			);
			// A deep listing names the folder itself, as Dropbox's does.
			const self = deep === '1' ? items.filter((x) => x.id === at) : [];
			const list = [...self, ...all];
			const n = Number(page);
			const per = at === '' ? 1 : 1000;
			return json({
				entries: list.slice(n * per, n * per + per).map(entry),
				cursor: `${at}|${deep}|${n + 1}`,
				has_more: (n + 1) * per < list.length
			});
		}
		if (url === `${DROPBOX_CONTENT}/files/download`) {
			const id = JSON.parse(headers['dropbox-api-arg']!).path;
			const i = items.find((x) => x.id === id);
			if (!i) return json({ error_summary: 'path/not_found/' }, 409);
			const bytes = new Uint8Array(i.size ?? 0).map((_, k) => k % 256);
			const m = /bytes=(\d+)-(\d+)/.exec(headers.range ?? '');
			return m
				? new Response(bytes.subarray(Number(m[1]), Number(m[2]) + 1), { status: 206 })
				: new Response(bytes, { status: 200 });
		}
		return json({}, 400);
	};
	return { f, asked };
}

const TREE: Item[] = [
	{ id: 'id:c', path: '/Comics' },
	{ id: 'id:a', path: '/Comics/Series A' },
	{ id: 'id:a1', path: '/Comics/Series A/v01.cbz', size: 10 },
	{ id: 'id:a2', path: '/Comics/Series A/Extras/v01.5.cbz', size: 5 },
	{ id: 'id:ar', path: '/Comics/Series A/old.cbr', size: 3 },
	{ id: 'id:at', path: '/Comics/Series A/notes.txt', size: 1 },
	{ id: 'id:l', path: '/Loose One.cbz', size: 7 }
];

const kept = (o: Partial<CloudKept> = {}): CloudKept => ({ ...emptyKept('dropbox'), ...o });

describe('Dropbox’s API', () => {
	it('names who signed in, with no body for an RPC that takes none', async () => {
		const d = fakeDropbox(TREE);
		expect(await dropbox.account(d.f, 't')).toBe('reader@example.com');
		expect(d.asked[0]!.body).toBeNull();
		expect(d.asked[0]!.headers.authorization).toBe('Bearer t');
	});

	it('lists the top past its first page, and a folder whole without itself', async () => {
		const d = fakeDropbox(TREE);
		const top = await dropboxBrowse.list(d.f, 't', null, false);
		expect(top.map((e) => e.name)).toEqual(['Comics', 'Loose One.cbz']);
		expect(d.asked.map((a) => a.url.slice(DROPBOX_API.length))).toEqual([
			'/files/list_folder',
			'/files/list_folder/continue'
		]);
		expect(d.asked[0]!.body).toMatchObject({ path: '', recursive: false });
		const deep = await dropboxBrowse.list(d.f, 't', 'id:a', true);
		expect(deep.map((e) => e.id)).toEqual(['id:a1', 'id:a2', 'id:ar', 'id:at']);
		expect(deep.find((e) => e.id === 'id:a1')).toEqual({
			id: 'id:a1',
			name: 'v01.cbz',
			folder: false,
			path: '/Comics/Series A/v01.cbz',
			size: 10,
			mtime: Date.parse('2024-01-02T00:00:00Z')
		});
	});

	it('asks for an item by id, and says one that isn’t there as nothing', async () => {
		const d = fakeDropbox(TREE);
		expect(await dropboxBrowse.stat(d.f, 't', 'id:a')).toMatchObject({
			folder: true,
			path: '/Comics/Series A'
		});
		expect(await dropboxBrowse.stat(d.f, 't', 'id:none')).toBeNull();
	});

	it('reads a range of a file by id, and downloads it whole', async () => {
		const d = fakeDropbox(TREE);
		const part = await dropbox.read(d.f, 't', { id: 'id:a1', path: '', size: 10, mtime: 0 }, 2, 5);
		expect([...part]).toEqual([2, 3, 4]);
		expect(d.asked[0]!.headers).toMatchObject({
			'dropbox-api-arg': '{"path":"id:a1"}',
			range: 'bytes=2-4'
		});
		const whole = await dropbox.download(d.f, 't', { id: 'id:a1', path: '', size: 10, mtime: 0 });
		expect((await whole.arrayBuffer()).byteLength).toBe(10);
		await expect(
			dropbox.read(d.f, 't', { id: 'id:gone', path: '', size: 1, mtime: 0 }, 0, 1)
		).rejects.toMatchObject({ kind: 'gone' });
	});

	it('escapes what a header can’t carry', () => {
		expect(headerJson({ path: '/Mangá\u007f' })).toBe('{"path":"/Mang\\u00e1\\u007f"}');
	});

	it('is the client and the browse of the service', () => {
		expect(clientOf('dropbox')).toBe(dropbox);
		expect(browseOf('dropbox')).toBe(dropboxBrowse);
		expect(() => browseOf('drive')).toThrow(/not browsed/);
	});
});

describe('the browse screen’s listing', () => {
	const e = (o: Partial<BrowseEntry>): BrowseEntry => ({
		id: 'x',
		name: 'x',
		folder: false,
		path: '/x',
		size: 0,
		mtime: 0,
		...o
	});

	it('draws folders first, then by name as a person counts', () => {
		const out = ordered([
			e({ name: 'v10.cbz' }),
			e({ name: 'v2.cbz' }),
			e({ name: 'B', folder: true }),
			e({ name: 'a', folder: true })
		]);
		expect(out.map((x) => x.name)).toEqual(['a', 'B', 'v2.cbz', 'v10.cbz']);
	});

	it('shows folders and what the scan reads or names, nothing else', () => {
		expect(shown(e({ name: 'a.cbz' }))).toBe(true);
		expect(shown(e({ name: 'a.pdf' }))).toBe(true);
		expect(shown(e({ name: 'a.txt' }))).toBe(false);
		expect(shown(e({ name: 'Any', folder: true }))).toBe(true);
	});

	it('counts a folder’s files, folders and bytes', () => {
		expect(
			countOf([
				e({ name: 'a.cbz', size: 4 }),
				e({ name: 'b.epub', size: 6 }),
				e({ name: 'c.txt', size: 100 }),
				e({ name: 'Sub', folder: true })
			])
		).toEqual({ files: 2, folders: 1, bytes: 10 });
	});

	it('tells what is under a folder, whatever its case', () => {
		expect(under('/Comics', '/comics/A/v.cbz')).toBe('A/v.cbz');
		expect(under('/Comics', '/Comic/v.cbz')).toBeNull();
		expect(under('/Comics', '/Comics')).toBeNull();
	});

	it('puts a chosen folder’s files under its name as chosen', () => {
		const files = filesOfFolder(
			{ id: 'id:a', path: '/Comics/Series A', name: 'Series A' },
			'/Comics/Renamed',
			[
				e({ id: '1', name: 'v01.cbz', path: '/Comics/Renamed/v01.cbz', size: 3 }),
				e({ id: '2', name: 'v/2.cbz', path: '/Comics/Renamed/Sub/v∕2.cbz', size: 3 }),
				e({ id: '3', name: 'x.cbz', path: '/Elsewhere/x.cbz' }),
				e({ id: '4', name: 'Sub', folder: true, path: '/Comics/Renamed/Sub' })
			]
		);
		expect(files.map((f) => f.path)).toEqual(['Series A/v01.cbz', 'Series A/Sub/v∕2.cbz']);
	});
});

describe('what a choice becomes, and RESCAN', () => {
	const chosen = kept({
		folders: [{ id: 'id:a', path: '/Comics/Series A', name: 'Series A' }],
		chosen: [{ id: 'id:l', path: '/Loose One.cbz', name: 'Loose One.cbz', size: 7, mtime: 0 }]
	});

	it('lists a chosen folder whole and a file chosen on its own at the top', async () => {
		const r = await dropbox.relist(fakeDropbox(TREE).f, 't', chosen);
		expect(r.files.map((f) => f.path)).toEqual([
			'Loose One.cbz',
			'Series A/Extras/v01.5.cbz',
			'Series A/old.cbr',
			'Series A/v01.cbz'
		]);
		expect(r.gone).toEqual([]);
		expect(r.missing).toEqual([]);
	});

	it('brings in a new volume, and names a file that went as gone', async () => {
		const first = await dropbox.relist(fakeDropbox(TREE).f, 't', chosen);
		const now = [
			...TREE.filter((i) => i.id !== 'id:l' && i.id !== 'id:a2'),
			{ id: 'id:a3', path: '/Comics/Series A/v02.cbz', size: 9 }
		];
		const r = await dropbox.relist(fakeDropbox(now).f, 't', { ...chosen, files: first.files });
		expect(r.files.map((f) => f.id)).toEqual(['id:ar', 'id:a1', 'id:a3']);
		expect(r.gone.map((g) => g.path).sort()).toEqual([
			'Loose One.cbz',
			'Series A/Extras/v01.5.cbz'
		]);
	});

	it('keeps a gone folder’s files listed, and names it missing', async () => {
		const first = await dropbox.relist(fakeDropbox(TREE).f, 't', chosen);
		const now = TREE.filter((i) => !i.path.startsWith('/Comics/Series A'));
		const r = await dropbox.relist(fakeDropbox(now).f, 't', { ...chosen, files: first.files });
		expect(r.missing.map((m) => m.path)).toEqual(['/Comics/Series A']);
		expect(r.files.map((f) => f.id).sort()).toEqual(['id:a1', 'id:a2', 'id:ar', 'id:l']);
		expect(r.gone).toEqual([]);
	});

	it('says a refused sign-in as itself, not as a folder gone', async () => {
		const refusing = async () => new Response('{}', { status: 401 });
		await expect(dropbox.relist(refusing, 't', chosen)).rejects.toBeInstanceOf(CloudError);
		await expect(dropbox.relist(refusing, 't', chosen)).rejects.toMatchObject({ kind: 'signin' });
	});
});
