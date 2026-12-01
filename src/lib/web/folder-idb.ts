/**
 * Where the web edition keeps which folder the library reads (doc/WEB-FOLDER.md,
 * "What the browser keeps"): one IndexedDB record, read by the page and by
 * the server worker alike (a dedicated worker has IndexedDB), so a tab that
 * takes the lead finds the folder by itself.
 *
 * Chrome and Edge keep the folder's handle here; nothing else can keep it
 * (SQLite cannot hold one). Firefox and Safari keep only the name and the way:
 * their Files live as long as the tab that picked them. A copy in the
 * browser's own storage is found by name under `COPY_DIR`.
 */

/** How this browser reads the folder (the same words as picked_folder.way). */
export type FolderWay = 'kept' | 'pick' | 'copy' | 'files';

export type KeptFolder = {
	name: string;
	way: FolderWay;
	/** Chrome and Edge: the folder itself, to ask again on a later visit. */
	handle?: FileSystemDirectoryHandle;
};

/** The OPFS folder COPY IN and a phone's files are copied into, one folder by name inside. */
export const COPY_DIR = 'tsundoku-folder';

const DB = 'tsundoku-folder';
const STORE = 'folder';
const KEY = 'current';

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

/** The folder the library reads, or null. */
export async function readKeptFolder(): Promise<KeptFolder | null> {
	return ((await run('readonly', (s) => s.get(KEY))) as KeptFolder | undefined) ?? null;
}

export async function keepFolder(f: KeptFolder): Promise<void> {
	await run('readwrite', (s) => s.put(f, KEY));
}

export async function forgetKeptFolder(): Promise<void> {
	await run('readwrite', (s) => s.delete(KEY));
}
