import { createHash } from 'node:crypto';
import { mkdir, open, readdir, readFile, rename, rm, stat, utimes } from 'node:fs/promises';
import { dataPaths } from '../data-dirs.ts';
import { join } from '../fspath.ts';
import { makeLine } from '../../in-line.ts';
import { isFull, readRoom, reserveOf, type Room } from '../../web/room.ts';

/**
 * Where a comic that is not a ZIP is read from: its pages unpacked once, to a
 * cache, and read from there as a folder (doc/IMPORT-FORMATS.md, "Loose
 * comics"). A RAR has no small reader and a solid one can't give its tenth
 * page without the nine before it; a 7z is the same. Whatever unpacks it
 * (bsdtar on a computer, rar.ts; the WebAssembly decoder, libarchive.ts) only
 * writes the pages into a folder it is handed; the rest is here, once:
 *
 * - A page is written under a number. No name of the archive's ever reaches
 *   the disk: not `..`, not an absolute one, not a link.
 * - A comic has a limit of pages and of bytes, counted on what is written, and
 *   one run has a limit of time.
 * - Pages are unpacked into a folder of their own and it is renamed when
 *   whole, so a run that was stopped leaves nothing that looks like a comic.
 * - One unpacks at a time: a scan's covers never unpack beside the comic
 *   being opened.
 */

/**
 * Why a comic can't be read, said to the reader as it is (pages/index.ts);
 * `pictures`: a PDF with a page a computer can't draw; `encrypted`: an
 * encrypted PDF a computer can't read, which asks no password; `unreadable`:
 * a file whose bytes couldn't be read just now (its open, its reads, or the
 * decoder's start failed), which says nothing of the archive itself; `full`:
 * the storage refused to keep its pages for want of room (`noRoom`).
 */
export type Refusal =
	'broken' | 'locked' | 'large' | 'tool' | 'pictures' | 'encrypted' | 'unreadable' | 'full';

export class ComicError extends Error {
	readonly why: Refusal;
	constructor(message: string, why: Refusal = 'broken') {
		super(message);
		this.why = why;
	}
}

/**
 * Whether this server is the web edition's, in a tab or on THIS PHONE, where
 * no program can be started and the cache is the browser's storage. Asked
 * when it matters, with the guard plain Node's type stripping can run.
 */
export const inTab = (): boolean => typeof __WEB_EDITION__ !== 'undefined' && __WEB_EDITION__;

/**
 * Whether a write was refused for want of room, by the house's rule
 * (src/lib/web/room.ts' `isFull`, asked of the error and of its cause, as
 * the download lanes ask it). In a tab and on THIS PHONE the cache is the
 * browser's storage, where SQLite's pool says a refused write as an I/O
 * error (`SQLITE_IOERR`, the row web/fs-store.js writes as a page's handle
 * closes); on a computer an I/O error is the disk failing, not a full one.
 */
export function noRoom(e: unknown, tab: boolean = inTab()): boolean {
	return isFull(e, tab) || isFull((e as { cause?: unknown } | null)?.cause, tab);
}

export const LIMITS = {
	pages: 5000,
	/** Of one comic, unpacked. */
	bytes: 2 * 1024 ** 3,
	/** Of one run of whatever unpacks it. */
	ms: 5 * 60_000,
	/**
	 * Of every comic kept unpacked: the ones opened longest ago go first. A
	 * tab keeps less where its share leaves less room (`cacheLimit`).
	 */
	cache: 4 * 1024 ** 3
};

/**
 * How much the cache may hold, with `held` in it now. In a tab and on THIS
 * PHONE the cache is the browser's share, which holds the library, any
 * folder copied in and the chapters kept as well, and a phone's is small: so
 * it keeps at most half of the room it could have, what it holds and what the
 * share has free past the library's reserve (src/lib/web/room.ts), and never
 * past its own limit. The other half is left to the downloads and the rest.
 * `room` is the browser's word, read as the cache is trimmed (after each
 * unpack), so it is as fresh as the last write it saw. Rounded, it can err
 * either way by its rounding: high, the reserve takes it, and a write that
 * still finds no room is told as the share being full; low, a comic is let
 * go early and unpacked again. With no reading (a computer, or a browser that
 * gives none) the limit is the cache's own.
 */
export function cacheLimit(held: number, room: Room | null): number {
	if (!room) return LIMITS.cache;
	return Math.min(LIMITS.cache, Math.max(0, (held + room.free - reserveOf(room)) / 2));
}

const IMAGE = /\.(jpe?g|png|webp|gif|avif|jxl)$/i;
export const comicCache = () => join(dataPaths().covers, 'comics');

export const natural = (a: string, b: string) =>
	a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' });
/** A member that is a page: a picture, outside a Mac's resource forks. */
export const isPage = (name: string) => IMAGE.test(name) && !/(^|\/)__MACOSX\//.test(name);
/** A member that is the comic's ComicInfo.xml, at its top. */
export const isComicInfo = (name: string) => name.toLowerCase() === 'comicinfo.xml';

/** Kept beside the pages when the archive had one, so a rescan reads it from the cache too. */
const INFO = 'comicinfo.xml';
/**
 * Marks a comic opened now, which is what the cache forgets by. The web
 * edition's fs has no `utimes`, and its stand-in throws as it is called
 * rather than failing a promise, so there the cache forgets by when a comic
 * was unpacked. A throw here must never read as "not unpacked": every page
 * asked would unpack the comic again.
 */
async function touch(dir: string): Promise<void> {
	try {
		await utimes(dir, new Date(), new Date());
	} catch {
		// Left as it was.
	}
}

/**
 * Writes a file of the cache whole, through a file handle rather than
 * `writeFile`. In a tab and on THIS PHONE the two differ: a file written
 * through a handle is kept in a file of its own in the browser's storage
 * (web/kept-files.js), where `writeFile` puts its bytes in a row of the
 * file table, on the server worker's one thread, which answers every
 * screen: measured at seconds a page (doc/IMPORT-FORMATS.md, "A 7z or a
 * tar"). On a computer both write a file.
 */
export async function writeWhole(path: string, bytes: Uint8Array): Promise<void> {
	const fh = await open(path, 'w');
	try {
		for (let at = 0; at < bytes.length;) at += (await fh.write(bytes.subarray(at))).bytesWritten;
	} finally {
		await fh.close();
	}
}

/** The pages of an unpacked comic: `00001.png`, … and nothing else of the folder. */
const PAGE_FILE = /^\d+\.[a-z0-9]+$/;

/** The page at `at` in an unpacked comic's folder, from 0, named `name` in its archive: `00001.png`. */
export const pageName = (at: number, name: string) =>
	`${String(at + 1).padStart(5, '0')}.${/[a-z0-9]+$/i.exec(name)![0].toLowerCase()}`;

/**
 * What unpacks one archive: its pages written into `dir` as `0`, `1`, … in
 * the archive's order, their names in the archive returned in that order, and
 * its ComicInfo.xml written as `comicinfo.xml` if it reads one. An unpack
 * that says it `placed` them writes each page as `pageName` would name it at
 * its place in the archive instead, so a page the reading order leaves where
 * it is is never renamed. Any way it fails is a `ComicError`, whose `why`
 * tells the archive's own refusals (damaged, locked, too large) from a file
 * that couldn't be read just now.
 */
export type Unpack = ((path: string, dir: string) => Promise<string[]>) & { placed?: true };

/**
 * The pages `unpack` wrote into `dir`, renamed into reading order (`order`,
 * each with its place `i` in the archive). In a tab a rename is a statement
 * on the store's table of files, written to disk on its own, so a rename for
 * every page cost a scan of archives a fifth (Firefox) to a third (Chromium)
 * of its time (doc/IMPORT-FORMATS.md, "A 7z or a tar"). So pages written
 * where they belong stay, and the others are set aside first, so none is
 * renamed over a page that has yet to move.
 */
async function place(dir: string, order: { name: string; i: number }[], unpack: Unpack) {
	const moves = order.map((o, at) => ({ ...o, at })).filter((o) => o.at !== o.i || !unpack.placed);
	if (!unpack.placed) {
		for (const o of moves) await rename(join(dir, String(o.i)), join(dir, pageName(o.at, o.name)));
		return;
	}
	const aside = (o: { i: number }) => join(dir, `moving-${o.i}`);
	for (const o of moves) await rename(join(dir, pageName(o.i, o.name)), aside(o));
	for (const o of moves) await rename(aside(o), join(dir, pageName(o.at, o.name)));
}

const files = async (dir: string): Promise<string[]> =>
	(await readdir(dir)).filter((f) => PAGE_FILE.test(f)).sort();

/** The comic's folder in the cache: its path, size and date, so another file under the name is another folder. */
export async function cacheDir(path: string): Promise<{ key: string; dir: string }> {
	const s = await stat(path);
	const key = createHash('sha1')
		.update(`${path}\0${s.size}\0${Math.round(s.mtimeMs)}`)
		.digest('hex')
		.slice(0, 20);
	return { key, dir: join(comicCache(), key) };
}

/**
 * One at a time: a scan's covers never unpack beside the comic being opened.
 * A line of in-line.ts under one key, its own, so it never waits on the media
 * jobs' turn (media/turn.ts) nor they on it.
 */
const turn = makeLine();
const opening = new Map<string, Promise<{ dir: string; files: string[] }>>();

/** Runs `job` after every unpack before it, whichever decoder it is. */
export function inTurn<T>(job: () => Promise<T>): Promise<T> {
	return turn.run('comics', job);
}

/** The comic's pages, unpacked by `unpack`: a folder and its files in reading order. */
export async function unpacked(
	path: string,
	unpack: Unpack
): Promise<{ dir: string; files: string[] }> {
	const { key, dir } = await cacheDir(path);
	try {
		const held = await files(dir);
		await touch(dir);
		return { dir, files: held };
	} catch {
		// Not unpacked, or forgotten since.
	}
	const busy = opening.get(key);
	if (busy) return busy;
	const job = inTurn(async () => {
		const partial = join(comicCache(), `${key}.${process.pid}.partial`);
		await rm(partial, { recursive: true, force: true });
		await mkdir(partial, { recursive: true });
		try {
			const names = await unpack(path, partial);
			const order = names.map((name, i) => ({ name, i })).sort((a, b) => natural(a.name, b.name));
			await place(partial, order, unpack);
			await rm(dir, { recursive: true, force: true });
			await rename(partial, dir);
		} catch (e) {
			// Its why is what is told: a share full enough to refuse the removal
			// too must not turn a full share into a raw failure. What it leaves
			// is a stopped run's folder, which `forget` sweeps.
			await rm(partial, { recursive: true, force: true }).catch(() => {});
			throw e;
		}
		await forget(key).catch(() => {});
		return { dir, files: await files(dir) };
	});
	opening.set(key, job);
	try {
		return await job;
	} finally {
		opening.delete(key);
	}
}

const making = new Map<string, Promise<string>>();

/**
 * One page of a comic kept in its cache folder from when it is first asked
 * for (a PDF's drawn pages, doc/IMPORT-FORMATS.md, "A PDF"), rather than the
 * whole comic unpacked at once: `make` gives its bytes and their extension,
 * once, in turn with every unpack, and the page's path is returned. The
 * folder is forgotten as an unpacked comic's is. A page the storage has no
 * room to keep is refused as `full`, said with `format`'s word.
 */
export async function cachedPage(
	path: string,
	index: number,
	make: () => Promise<{ bytes: Uint8Array; ext: string }>,
	format = 'PDF'
): Promise<string> {
	const { key, dir } = await cacheDir(path);
	const name = String(index + 1).padStart(5, '0');
	const held = async () => {
		const f = (await readdir(dir).catch(() => [])).find(
			(f) => PAGE_FILE.test(f) && f.startsWith(`${name}.`)
		);
		return f === undefined ? null : join(dir, f);
	};
	const kept = await held();
	if (kept) {
		await touch(dir);
		return kept;
	}
	const id = `${key}/${name}`;
	const busy = making.get(id);
	if (busy) return busy;
	const job = inTurn(async () => {
		const again = await held();
		if (again) return again;
		const { bytes, ext } = await make();
		await mkdir(dir, { recursive: true });
		const file = join(dir, `${name}.${ext}`);
		// Whole or not there: a page cut off by a stop would be served as it is.
		try {
			await writeWhole(`${file}.partial`, bytes);
		} catch (e) {
			// Nothing half-written is left, on a computer's disk either.
			await rm(`${file}.partial`, { force: true }).catch(() => {});
			if (!noRoom(e)) throw e;
			// Its words, built where they are said (words.ts imports this module).
			throw (await import('./words.ts')).comicWords.full(format);
		}
		await rename(`${file}.partial`, file);
		await forget(key).catch(() => {});
		return file;
	});
	making.set(id, job);
	try {
		return await job;
	} finally {
		making.delete(id);
	}
}

/** The ComicInfo.xml an unpack kept beside the pages, or null. */
export async function keptInfo(dir: string): Promise<string | null> {
	try {
		return await readFile(join(dir, INFO), 'utf8');
	} catch {
		return null;
	}
}

/** Where an unpack writes the ComicInfo.xml it read (`Unpack`). */
export const infoPath = (dir: string) => join(dir, INFO);

/**
 * Keeps the cache under its limit (`cacheLimit`, from `room`, the browser's
 * share where there is one), `but` aside: the comics opened longest ago go,
 * and what a stopped run left.
 */
export async function forget(
	but: string,
	room: () => Promise<Room | null> = () => (inTab() ? readRoom() : Promise.resolve(null))
): Promise<void> {
	const held: { path: string; at: number; bytes: number; whole: boolean }[] = [];
	for (const name of await readdir(comicCache())) {
		const path = join(comicCache(), name);
		let bytes = 0;
		for (const f of await readdir(path)) bytes += (await stat(join(path, f))).size;
		held.push({ path, at: (await stat(path)).mtimeMs, bytes, whole: !name.endsWith('.partial') });
	}
	let total = held.reduce((n, h) => n + h.bytes, 0);
	const limit = cacheLimit(total, await room());
	for (const h of held.sort((a, b) => a.at - b.at)) {
		if (h.path.endsWith(but)) continue;
		if (h.whole ? total <= limit : Date.now() - h.at < 60 * 60_000) continue;
		await rm(h.path, { recursive: true, force: true });
		total -= h.bytes;
	}
}
