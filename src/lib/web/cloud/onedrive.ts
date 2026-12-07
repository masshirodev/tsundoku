/**
 * OneDrive (doc/WEB-CLOUD.md, "Dropbox and OneDrive"): the reader's whole
 * OneDrive, read only (`Files.Read`), browsed in tsundoku's look on Dropbox's
 * screen. Microsoft Graph v1.0 under `/me/drive`; everything is asked for by
 * the item's id, which survives a rename or a move. Pure but for the `fetch`
 * each call is handed, and a short memory of download addresses.
 *
 * A file's bytes never come from `/content`: it answers with a redirect,
 * which a browser refuses after a preflight (every call here sends
 * `Authorization`). Graph's way for a page is the item's
 * `@microsoft.graph.downloadUrl`, an address that carries its own
 * permission, is read with no token and no preflight, and honours `Range`.
 * It works for a while (about an hour), so it is asked for again after that.
 */
import { call, CloudError, range, rangedBytes, type Fetch } from './http.ts';
import { orNull, relistBrowsed, type Browse, type BrowseEntry } from './browse.ts';
import type { ServiceClient } from './client.ts';

export const GRAPH = 'https://graph.microsoft.com/v1.0';

const FIELDS = 'id,name,size,folder,file,lastModifiedDateTime,parentReference';

type GraphItem = {
	id: string;
	name: string;
	size?: number;
	folder?: { childCount?: number };
	file?: unknown;
	lastModifiedDateTime?: string;
	parentReference?: { path?: string };
	'@microsoft.graph.downloadUrl'?: string;
};

/** Where an item is, as the reader sees it: `/Books/Manga`, from its parent's `/drive/root:/Books`. */
export function pathOf(i: GraphItem): string {
	const parent = i.parentReference?.path ?? '';
	const at = parent.indexOf('root:');
	const above = at < 0 ? '' : decodeURIComponent(parent.slice(at + 'root:'.length));
	return `${above.replace(/\/$/, '')}/${i.name}`;
}

const entryOf = (i: GraphItem): BrowseEntry => ({
	id: i.id,
	name: i.name,
	folder: !!i.folder,
	path: pathOf(i),
	size: i.size ?? 0,
	mtime: i.lastModifiedDateTime ? Date.parse(i.lastModifiedDateTime) : 0
});

const item = (id: string) => `${GRAPH}/me/drive/items/${encodeURIComponent(id)}`;

async function json<T>(f: Fetch, url: string, token: string): Promise<T> {
	return (await (await call(f, url, token)).json()) as T;
}

/** Who signed in: the account's email, else its sign-in name, else its name. */
export async function onedriveAccount(f: Fetch, token: string): Promise<string> {
	const a = await json<{ mail?: string; userPrincipalName?: string; displayName?: string }>(
		f,
		`${GRAPH}/me?$select=mail,userPrincipalName,displayName`,
		token
	);
	return a.mail ?? a.userPrincipalName ?? a.displayName ?? '';
}

/** A folder's own entries, every page of them. */
async function children(f: Fetch, token: string, id: string | null): Promise<GraphItem[]> {
	const out: GraphItem[] = [];
	let url: string | undefined =
		`${id === null ? `${GRAPH}/me/drive/root` : item(id)}/children?$select=${FIELDS}&$top=999`;
	while (url) {
		const a: { value: GraphItem[]; '@odata.nextLink'?: string } = await json(f, url, token);
		out.push(...a.value);
		url = a['@odata.nextLink'];
	}
	return out;
}

export const onedriveBrowse: Browse = {
	async stat(f, token, id) {
		const i = await orNull(json<GraphItem>(f, `${item(id)}?$select=${FIELDS}`, token));
		return i ? entryOf(i) : null;
	},
	async list(f, token, id, deep) {
		// Graph lists one folder at a time; a whole folder is walked, a level at a time.
		const out: BrowseEntry[] = [];
		const queue: (string | null)[] = [id];
		while (queue.length > 0) {
			for (const i of await children(f, token, queue.shift()!)) {
				const e = entryOf(i);
				out.push(e);
				if (deep && e.folder) queue.push(e.id);
			}
			if (!deep) break;
		}
		return out;
	}
};

/** How long a download address is trusted before it is asked for again. */
const ADDRESS_MS = 30 * 60_000;
const addresses = new Map<string, { url: string; at: number }>();

/** The item's download address, kept a while. */
async function downloadUrl(f: Fetch, token: string, id: string, fresh = false): Promise<string> {
	const was = addresses.get(id);
	if (!fresh && was && Date.now() - was.at < ADDRESS_MS) return was.url;
	const i = await json<GraphItem>(f, `${item(id)}?$select=id,@microsoft.graph.downloadUrl`, token);
	const url = i['@microsoft.graph.downloadUrl'];
	if (!url) throw new CloudError('failed', 'OneDrive gave no address to download it from');
	addresses.set(id, { url, at: Date.now() });
	return url;
}

/**
 * The bytes at a download address, with no token: the address is its own
 * permission. One that stopped working is asked for again, once.
 */
async function fromAddress(
	f: Fetch,
	token: string,
	id: string,
	headers: Record<string, string>
): Promise<Response> {
	for (const fresh of [false, true]) {
		const url = await downloadUrl(f, token, id, fresh);
		let r: Response;
		try {
			r = await f(url, { headers });
		} catch (e) {
			throw new CloudError('down', `not answering: ${String((e as Error)?.message ?? e)}`);
		}
		if (r.ok) return r;
		if (fresh || (r.status !== 401 && r.status !== 403 && r.status !== 404)) {
			throw new CloudError(r.status === 404 ? 'gone' : 'failed', `${r.status}`);
		}
		addresses.delete(id);
	}
	throw new CloudError('failed', 'unreachable');
}

export async function onedriveRead(
	f: Fetch,
	token: string,
	id: string,
	start: number,
	end: number
): Promise<Uint8Array> {
	const r = await fromAddress(f, token, id, { range: range(start, end) });
	return rangedBytes(r, start, end);
}

export const onedriveDownload = (f: Fetch, token: string, id: string): Promise<Response> =>
	fromAddress(f, token, id, {});

export const onedrive: ServiceClient = {
	account: onedriveAccount,
	read: (f, token, file, start, end) => onedriveRead(f, token, file.id, start, end),
	download: (f, token, file) => onedriveDownload(f, token, file.id),
	relist: (f, token, kept) => relistBrowsed(onedriveBrowse, f, token, kept)
};

/** Forgets every download address (a spec starts each case afresh). */
export const forgetAddresses = (): void => addresses.clear();
