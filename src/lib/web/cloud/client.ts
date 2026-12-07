/**
 * One way to ask any of the three services what the server worker and the
 * screens need (doc/WEB-CLOUD.md): who signed in, what is there now (RESCAN),
 * a file's bytes, a file whole. The token is the service's record's
 * (kept.ts), renewed with no window where the service allows it.
 */
import { CloudError, type Fetch } from './http.ts';
import { renew, renewsQuietly, SignInError, stale, type Token } from './oauth.ts';
import type { CloudConfig, CloudService } from './services.ts';
import type { CloudFile } from './files.ts';
import type { ChosenFolder, CloudKept } from './kept.ts';
import { driveAccount, driveDownload, driveFiles, driveRead, driveStat } from './drive.ts';
import { dropbox, dropboxBrowse } from './dropbox.ts';
import { onedrive, onedriveBrowse } from './onedrive.ts';
import type { Browse } from './browse.ts';

/** A file that was there and is not now, found at RESCAN (Err-Gone). */
export type GoneFile = { id: string; path: string };

/** What a RESCAN found: the files now, what went, and chosen folders no longer there. */
export type Relisted = { files: CloudFile[]; gone: GoneFile[]; missing: ChosenFolder[] };

export type ServiceClient = {
	account(f: Fetch, token: string): Promise<string>;
	read(f: Fetch, token: string, file: CloudFile, start: number, end: number): Promise<Uint8Array>;
	download(f: Fetch, token: string, file: CloudFile): Promise<Response>;
	relist(f: Fetch, token: string, kept: CloudKept): Promise<Relisted>;
};

const drive: ServiceClient = {
	account: driveAccount,
	read: (f, token, file, start, end) => driveRead(f, token, file.id, start, end),
	download: (f, token, file) => driveDownload(f, token, file.id),
	async relist(f, token, kept) {
		// Drive's picks are files: each asked for as it is now. A file gone
		// from Drive (deleted, trashed, unshared) leaves the picks' listing; its
		// chapters are marked gone by the scan, never deleted silently.
		const gone: GoneFile[] = [];
		const now = new Map<string, { size: number; mtime: number }>();
		for (const file of kept.files) {
			const s = await driveStat(f, token, file.id);
			if (s === 'gone') gone.push({ id: file.id, path: file.path });
			else now.set(file.id, s);
		}
		const picks = kept.picks
			.filter((p) => p.folder || now.has(p.id))
			.map((p) => {
				const s = now.get(p.id);
				return s ? { ...p, size: s.size || p.size, mtime: s.mtime || p.mtime } : p;
			});
		return { files: driveFiles(picks, kept.names), gone, missing: [] };
	}
};

const CLIENTS: Record<CloudService, ServiceClient> = { drive, dropbox, onedrive };
const BROWSE: Partial<Record<CloudService, Browse>> = {
	dropbox: dropboxBrowse,
	onedrive: onedriveBrowse
};

/** How a browsed service (Dropbox, OneDrive) lists a folder for the browse screen. */
export function browseOf(service: CloudService): Browse {
	const b = BROWSE[service];
	if (!b) throw new Error(`${service} is not browsed`);
	return b;
}

export const clientOf = (service: CloudService): ServiceClient => CLIENTS[service];

/**
 * Where a service's token comes from and goes back to: the record in
 * IndexedDB, in the page and in the worker alike.
 */
export type TokenStore = {
	read(service: CloudService): Promise<CloudKept | null>;
	write(service: CloudService, token: Token): Promise<void>;
};

/**
 * The service's access token, ready to use: renewed first when it is about to
 * stop and the service renews with no window (Dropbox; Microsoft within its
 * day). Otherwise `SignInError('quiet')`: the screens say SIGN IN AGAIN, and
 * ask on the next ▶ (note n5). Signed out is the same: nothing to read with.
 */
export async function tokenFor(
	service: CloudService,
	c: CloudConfig,
	store: TokenStore,
	f: Fetch,
	now: number
): Promise<string> {
	const k = await store.read(service);
	if (!k?.token) throw new SignInError('quiet', 'signed out');
	if (!stale(k.token, now)) return k.token.access;
	if (!renewsQuietly(service, k.token, now))
		throw new SignInError('quiet', 'the sign-in ran out and needs a window to renew');
	const next = await renew(service, c, k.token, f, now);
	await store.write(service, next);
	return next.access;
}

/**
 * A call with the service's token; one 401 renews the token where the
 * service allows it with no window, and tries once more.
 */
export async function withToken<T>(
	service: CloudService,
	c: CloudConfig,
	store: TokenStore,
	f: Fetch,
	act: (token: string) => Promise<T>,
	now: () => number = Date.now
): Promise<T> {
	const token = await tokenFor(service, c, store, f, now());
	try {
		return await act(token);
	} catch (e) {
		if (!(e instanceof CloudError) || e.kind !== 'signin') throw e;
		const k = await store.read(service);
		if (!k?.token || !renewsQuietly(service, k.token, now()))
			throw new SignInError('quiet', 'the service refused the sign-in');
		const next = await renew(service, c, k.token, f, now());
		await store.write(service, next);
		return act(next.access);
	}
}
