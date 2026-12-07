/**
 * Dropbox (doc/WEB-CLOUD.md, "Dropbox and OneDrive"): the reader's whole
 * Dropbox, read only (`files.metadata.read files.content.read`), browsed in
 * tsundoku's look. HTTP API v2: the RPC endpoints take JSON in the body on
 * api.dropboxapi.com; a file's bytes come from content.dropboxapi.com with
 * the argument in the `Dropbox-API-Arg` header, ranged. Everything is asked
 * for by id (`id:…`), which survives a rename or a move. Pure but for the
 * `fetch` each call is handed.
 */
import { call, range, rangedBytes, type Fetch } from './http.ts';
import { orNull, relistBrowsed, type Browse, type BrowseEntry } from './browse.ts';
import type { ServiceClient } from './client.ts';

export const DROPBOX_API = 'https://api.dropboxapi.com/2';
export const DROPBOX_CONTENT = 'https://content.dropboxapi.com/2';

/**
 * JSON safe in a header: Dropbox asks for every character from 0x7F up as a
 * `\uXXXX` escape. Ids are ASCII, but a path would not be.
 */
export const headerJson = (v: unknown): string =>
	JSON.stringify(v).replace(
		/[\u007f-￿]/g,
		(c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`
	);

type DropboxEntry = {
	'.tag': 'file' | 'folder' | 'deleted';
	id?: string;
	name: string;
	path_display?: string;
	size?: number;
	server_modified?: string;
};

function entryOf(e: DropboxEntry): BrowseEntry | null {
	if (e['.tag'] === 'deleted' || !e.id) return null;
	return {
		id: e.id,
		name: e.name,
		folder: e['.tag'] === 'folder',
		path: e.path_display ?? `/${e.name}`,
		size: e.size ?? 0,
		mtime: e.server_modified ? Date.parse(e.server_modified) : 0
	};
}

const rpc = (f: Fetch, token: string, endpoint: string, body: unknown) =>
	call(f, `${DROPBOX_API}/${endpoint}`, token, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(body)
	});

/** Who signed in: the account's email, else its name. */
export async function dropboxAccount(f: Fetch, token: string): Promise<string> {
	// An RPC with no argument takes no body and no content type.
	const r = await call(f, `${DROPBOX_API}/users/get_current_account`, token, { method: 'POST' });
	const a = (await r.json()) as { email?: string; name?: { display_name?: string } };
	return a.email ?? a.name?.display_name ?? '';
}

export const dropboxBrowse: Browse = {
	async stat(f, token, id) {
		const r = await orNull(rpc(f, token, 'files/get_metadata', { path: id }));
		return r ? entryOf((await r.json()) as DropboxEntry) : null;
	},
	async list(f, token, id, deep) {
		const out: BrowseEntry[] = [];
		// The top of the reader's Dropbox is the empty path.
		let r = await rpc(f, token, 'files/list_folder', {
			path: id ?? '',
			recursive: deep,
			limit: 2000
		});
		for (;;) {
			const a = (await r.json()) as { entries: DropboxEntry[]; cursor: string; has_more: boolean };
			for (const e of a.entries) {
				const b = entryOf(e);
				// A deep listing names the folder itself among its entries.
				if (b && b.id !== id) out.push(b);
			}
			if (!a.has_more) return out;
			r = await rpc(f, token, 'files/list_folder/continue', { cursor: a.cursor });
		}
	}
};

/** A file's bytes from `start` to before `end`. */
export async function dropboxRead(
	f: Fetch,
	token: string,
	id: string,
	start: number,
	end: number
): Promise<Uint8Array> {
	const r = await call(f, `${DROPBOX_CONTENT}/files/download`, token, {
		method: 'POST',
		headers: { 'dropbox-api-arg': headerJson({ path: id }), range: range(start, end) }
	});
	return rangedBytes(r, start, end);
}

/** A file's whole body as a stream, to keep it. */
export const dropboxDownload = (f: Fetch, token: string, id: string): Promise<Response> =>
	call(f, `${DROPBOX_CONTENT}/files/download`, token, {
		method: 'POST',
		headers: { 'dropbox-api-arg': headerJson({ path: id }) }
	});

export const dropbox: ServiceClient = {
	account: dropboxAccount,
	read: (f, token, file, start, end) => dropboxRead(f, token, file.id, start, end),
	download: (f, token, file) => dropboxDownload(f, token, file.id),
	relist: (f, token, kept) => relistBrowsed(dropboxBrowse, f, token, kept)
};
