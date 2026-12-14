import { open } from 'node:fs/promises';
import { fromHandle, MAGIC } from '../../library-file/container.ts';
import { holdsCollector, type Holds } from '../../library-file/holds.ts';
import { openLibraryFile, type LibraryFile } from '../../library-file/read.ts';

/**
 * A library file waiting to be opened (doc/LIBRARY-FILE.md, "The preview"): what
 * it holds, and its password, kept in memory between the pass that checked it
 * and OPEN. **The password is nowhere else**: not in the row, an address or a
 * log. After a restart, a takeover or KEPT_MS the page asks for it again.
 */

/** Two, since each holds a whole library's titles: this one and the one before it. */
const KEPT_MOST = 2;
export const KEPT_MS = 60 * 60 * 1000;

type Kept = { path: string; password: string | null; holds: Holds; at: number };
const kept = new Map<number, Kept>();

/** Whether these are a library file's first bytes. Its name says nothing. */
export const isLibraryFile = (start: Uint8Array): boolean =>
	start.length >= MAGIC.length && MAGIC.every((b, i) => start[i] === b);

/** Reads the stored file piece by piece, and lets it go whatever happens. */
export async function withFile<T>(
	path: string,
	password: string | null,
	work: (file: LibraryFile) => Promise<T>
): Promise<T> {
	const handle = await open(path, 'r');
	try {
		const { size } = await handle.stat();
		return await work(await openLibraryFile(fromHandle(handle, size), { password }));
	} finally {
		await handle.close();
	}
}

/** The whole check, and what the file holds. Throws `LibraryFileRefused`. */
export const readHolds = (path: string, password: string | null): Promise<Holds> =>
	withFile(path, password, async (file) => {
		const seen = holdsCollector();
		return seen.done(await file.checked(seen.each));
	});

export function keep(id: number, k: Omit<Kept, 'at'>, now = Date.now()): void {
	kept.delete(id);
	kept.set(id, { ...k, at: now });
	for (const other of [...kept.keys()].slice(0, -KEPT_MOST)) kept.delete(other);
}

/** What is kept of a file, each look keeping it longer; null once it is not. */
export function keptOf(id: number, now = Date.now()): Kept | null {
	for (const [other, k] of kept) if (now - k.at > KEPT_MS) kept.delete(other);
	const k = kept.get(id);
	if (!k) return null;
	keep(id, k, now);
	return k;
}

export const forget = (id: number): void => void kept.delete(id);

/** For a spec: as after a restart. */
export const forgetAll = (): void => kept.clear();
