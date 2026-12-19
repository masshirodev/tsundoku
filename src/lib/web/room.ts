import type { SourceFamily } from '../library/kinds.ts';
import type { Edition } from '../library/start.ts';

/**
 * What each edition keeps of the sources (doc/DOWNLOADS.md, "Where each edition
 * downloads"), by family, never by kind. The one answer behind every door that
 * would queue: the queue refuses a chapter it would never fetch, and each
 * screen is handed it with what it loads (src/lib/server/edition.ts).
 */
const DOWNLOADS: Record<Edition, readonly SourceFamily[]> = {
	self: ['mihon', 'lnreader', 'aniyomi'],
	web: ['mihon', 'lnreader'],
	local: ['mihon', 'lnreader']
};
export const downloadsHere = (on: Edition, family: SourceFamily): boolean =>
	DOWNLOADS[on].includes(family);

/** Which edition a page is, for a bar that no load answers: web/boot.js leaves the app's bridge there. */
export const editionHere = (web: boolean = __WEB_EDITION__): Edition =>
	!web ? 'self' : (globalThis as { __tsundokuApp?: unknown }).__tsundokuApp ? 'local' : 'web';

/**
 * The room a browser leaves this site (doc/DOWNLOADS.md, "A full device
 * waits"). `navigator.storage.estimate()` answers for the whole origin: the
 * library, its files, the cached chapters and the app itself. It is rounded,
 * and may be wrong, so what it says is said as "about", and a write can still
 * find the storage full.
 */
export type Room = {
	/** Everything this site keeps here, in bytes. */
	used: number;
	/** What the browser would still take. */
	free: number;
};

const MB = 1024 * 1024;

/**
 * What downloading never takes. The library's own database lives in the same
 * quota: filled to the last byte, the page just read could not be saved. A
 * quarter of a gigabyte is several times a large library, and one long strip
 * that came out bigger than was guessed; a tenth where the browser gives little.
 */
export const reserveOf = (r: Room): number => Math.min(256 * MB, (r.used + r.free) / 10);

/** A chapter nobody can guess the size of: the series has none yet. */
export const UNKNOWN_CHAPTER = 25 * MB;

/** What downloads may still use. */
export const roomLeft = (r: Room): number => Math.max(0, Math.round(r.free - reserveOf(r)));

/** Whether a chapter of about `need` bytes may start. */
export const fits = (r: Room, need: number): boolean => roomLeft(r) >= need;

/** The browser's answer; null where it has none. */
export async function readRoom(
	storage: Pick<StorageManager, 'estimate'> | undefined = globalThis.navigator?.storage
): Promise<Room | null> {
	try {
		const { usage, quota } = (await storage?.estimate()) ?? {};
		if (typeof usage !== 'number' || typeof quota !== 'number') return null;
		return { used: usage, free: Math.max(0, quota - usage) };
	} catch {
		return null;
	}
}

/**
 * Whether a failure is the storage being full. A file's write says ENOSPC
 * (web/kept-files.js); through SQLite the same refusal is an I/O error, because
 * the browser's pool has no other word for a write that did not happen.
 */
export function isFull(e: unknown): boolean {
	const { code, name } = (e ?? {}) as { code?: unknown; name?: unknown };
	return (
		name === 'QuotaExceededError' ||
		(typeof code === 'string' && /^(ENOSPC|SQLITE_FULL|SQLITE_IOERR.*)$/.test(code))
	);
}
