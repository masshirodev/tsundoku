/**
 * What this browser keeps of each cloud service (doc/WEB-CLOUD.md, "What the
 * browser keeps"): one IndexedDB record per service, read by the page and by
 * the server worker alike, so a tab that takes the lead finds every service
 * by itself. The sign-in lives here and nowhere else: not in the library's
 * SQLite (a saved report or a backup reads that), never on any server.
 */
import type { Token } from './oauth.ts';
import type { CloudService } from './services.ts';
import type { CloudFile } from './files.ts';
import type { DrivePick, FolderNames } from './drive.ts';

/** A folder the reader chose in a browse screen (Dropbox, OneDrive): read whole at each RESCAN. */
export type ChosenFolder = {
	/** The service's id for it, which survives a rename on Dropbox and OneDrive. */
	id: string;
	/** Its path as the reader saw it: `/Comics/Manga`. */
	path: string;
	name: string;
};

/** A file the reader chose on its own in a browse screen. */
export type ChosenFile = { id: string; path: string; name: string; size: number; mtime: number };

/** READ FROM THE CLOUD, or COPY IN (owner's answer 3). */
export type CloudWay = 'cloud' | 'copy';

export type CloudKept = {
	service: CloudService;
	/** Who signed in: an email, or the name the service gives. */
	account: string;
	/** Null once signed out (SIGN OUT keeps the picks and anything kept, note n6). */
	token: Token | null;
	way: CloudWay;
	/** Drive: what was picked, and the folders' names the app may see. */
	picks: DrivePick[];
	names: FolderNames;
	/** Dropbox and OneDrive: what was chosen in the browse screen. */
	folders: ChosenFolder[];
	chosen: ChosenFile[];
	/** The files under the service's mount, as last listed. */
	files: CloudFile[];
};

export const emptyKept = (service: CloudService): CloudKept => ({
	service,
	account: '',
	token: null,
	way: 'cloud',
	picks: [],
	names: {},
	folders: [],
	chosen: [],
	files: []
});

/** The OPFS folder kept files live in: `<KEEP_DIR>/<service>/<file id>`. */
export const KEEP_DIR = 'tsundoku-cloud';

const DB = 'tsundoku-cloud';
const STORE = 'services';

function open(): Promise<IDBDatabase> {
	return new Promise((resolve, reject) => {
		const r = indexedDB.open(DB, 1);
		r.onupgradeneeded = () => r.result.createObjectStore(STORE);
		r.onsuccess = () => resolve(r.result);
		r.onerror = () => reject(r.error);
	});
}

async function run<T>(
	mode: IDBTransactionMode,
	act: (s: IDBObjectStore) => IDBRequest<T>
): Promise<T> {
	const db = await open();
	try {
		return await new Promise<T>((resolve, reject) => {
			const tx = db.transaction(STORE, mode);
			const req = act(tx.objectStore(STORE));
			tx.oncomplete = () => resolve(req.result);
			tx.onerror = () => reject(tx.error);
			tx.onabort = () => reject(tx.error);
		});
	} finally {
		db.close();
	}
}

export async function readKept(service: CloudService): Promise<CloudKept | null> {
	return ((await run('readonly', (s) => s.get(service))) as CloudKept | undefined) ?? null;
}

export async function readAllKept(): Promise<CloudKept[]> {
	return (await run('readonly', (s) => s.getAll())) as CloudKept[];
}

export async function writeKept(k: CloudKept): Promise<void> {
	await run('readwrite', (s) => s.put(k, k.service));
}

/** Changes one service's record, creating it when there is none. */
export async function updateKept(
	service: CloudService,
	change: (k: CloudKept) => CloudKept
): Promise<CloudKept> {
	const next = change((await readKept(service)) ?? emptyKept(service));
	await writeKept(next);
	return next;
}

export async function forgetKept(service: CloudService): Promise<void> {
	await run('readwrite', (s) => s.delete(service));
}
