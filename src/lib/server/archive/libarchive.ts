import { open, readFile, type FileHandle } from 'node:fs/promises';
import { libarchiveWasm, type LibarchiveWasm } from 'libarchive-wasm';
import { join } from '../fspath.ts';
import {
	ComicError,
	inTab,
	infoPath,
	isComicInfo,
	isPage,
	LIMITS,
	noRoom,
	pageName,
	writeWhole,
	type Unpack
} from './cache.ts';
import { comicWords } from './words.ts';

/**
 * A 7z or a tar in every edition, and a RAR in a tab, on THIS PHONE and on a
 * computer with no bsdtar, read by libarchive compiled to WebAssembly
 * (`libarchive-wasm`, doc/IMPORT-FORMATS.md, "A 7z or a tar" and "A CBR").
 * It runs on the server's one thread, which answers every screen, so it
 * decodes in slices: a megabyte at a time, and a turn of the event loop given back
 * whenever a slice has run for `SLICE_MS`.
 *
 * The archive is a download's word, not a fact. Its sizes are what its
 * headers claim, and a small stream can inflate to gigabytes, so the limits
 * count what is decoded, as it is decoded; the time limit is a deadline
 * checked between slices. Only regular files are read: a link, a folder or a
 * device is passed over, and a page is written under a number, never under
 * the archive's name for it.
 */

/** How long one slice may hold the thread before it gives a turn back. */
export const SLICE_MS = 20;
/** How much is decoded in one call. */
const CHUNK = 1024 * 1024;
/** How much of the file is read into the decoder's memory in one read. */
const READ = 4 * 1024 * 1024;
/**
 * The most memory the decoder can grow to (the package's `getHeapMax`). It
 * reads from its own memory, so the whole file has to go there.
 */
const HEAP_MAX = 2 * 1024 ** 3;
/** A ComicInfo.xml larger than this is not one. */
const INFO_MAX = 1024 * 1024;
const REGULAR = 0o100000;
const TYPE_MASK = 0o170000;

/** The decoder's WebAssembly, compiled once; each archive gets an instance of its own. */
let compiled: Promise<WebAssembly.Module> | null = null;

async function wasmBytes(): Promise<Uint8Array> {
	// The tab's build carries the file in its own code (libarchive-web.ts).
	// The guard is written out where the import is, so a computer's build
	// drops the import, and the copy of the file it holds, with it.
	if (typeof __WEB_EDITION__ !== 'undefined' && __WEB_EDITION__)
		return (await import('./libarchive-web.ts')).wasmBytes();
	const { createRequire } = await import('node:module');
	return readFile(createRequire(import.meta.url).resolve('libarchive-wasm/dist/libarchive.wasm'));
}

/**
 * A fresh instance, so the memory one archive grew to goes with it instead of
 * staying with the server. A failure to compile or to instantiate rejects:
 * Emscripten's glue waits for `done` and has no door for a failure, so a
 * refused instantiation is raced past it. Left to the glue, it would never
 * settle, and the unpack would hold cache.ts' turn, and every unpack, draw
 * and measure behind it, for good.
 */
async function instance(): Promise<LibarchiveWasm> {
	compiled ??= wasmBytes().then((b) => WebAssembly.compile(b as Uint8Array<ArrayBuffer>));
	const module = await compiled.catch((e: unknown) => {
		compiled = null;
		throw e;
	});
	let failed: (e: unknown) => void = () => {};
	const refused = new Promise<never>((_, reject) => (failed = reject));
	const arg = {
		instantiateWasm(
			imports: WebAssembly.Imports,
			done: (i: WebAssembly.Instance, m: WebAssembly.Module) => void
		) {
			WebAssembly.instantiate(module, imports)
				.then((i) => done(i, module))
				.catch(failed);
			return {};
		}
	};
	return Promise.race([started(arg), refused]);
}

function started(arg: Parameters<typeof libarchiveWasm>[0]): Promise<LibarchiveWasm> {
	if (!inTab()) return libarchiveWasm(arg);
	// The server worker says it is Node (web/process.js sets
	// `process.versions.node`), and Emscripten's glue would then reach for
	// `__dirname` and a file system. It tells which it is in the call's first,
	// synchronous step, so the worker is itself for that step alone.
	const p = globalThis.process as { versions: unknown };
	const versions = p.versions;
	p.versions = {};
	try {
		return libarchiveWasm(arg);
	} finally {
		p.versions = versions;
	}
}

/** Gives the thread back when the slice has run its time, and stops past the deadline. */
function slicer(deadline: number, words: () => ComicError) {
	let since = performance.now();
	return async () => {
		if (Date.now() > deadline) throw words();
		if (performance.now() - since < SLICE_MS) return;
		await new Promise((r) => setTimeout(r, 0));
		since = performance.now();
		if (Date.now() > deadline) throw words();
	};
}

/**
 * Whether the archive ended rather than broke. The package's
 * `archive_read_next_entry` answers nothing for both, and often leaves no
 * error, so it is asked once more: after an end libarchive says it is in
 * state `eof`, and after a failure it says something else or nothing (a RAR 4
 * cut inside a header says nothing at all). An archive of no member at all is
 * a 7z whose header (at its end) was cut off, or no archive.
 */
function endedWell(lib: LibarchiveWasm, archive: number, members: number): boolean {
	if (members === 0) return false;
	lib.read_next_entry(archive);
	return /state 'eof'/.test(lib.error_string(archive) ?? '');
}

/**
 * What failed before the decode began, as a refusal: the file's open, its
 * measure, its reads, or the decoder's start. None of these says anything of
 * the archive (a file moved off the phone, a picked file changed since the
 * walk, a cloud range that failed, a browser that wouldn't compile the
 * decoder), so none is called damage. A refusal of ours, a file too large or
 * cut short since it was measured, is told as it is.
 */
function unread(e: unknown, format: string): ComicError {
	return e instanceof ComicError ? e : comicWords.unreadable(format);
}

/**
 * A page or the ComicInfo.xml written to the cache. A write the storage
 * refuses for want of room is the share being full, any other the storage
 * failing just now: neither is the archive's damage.
 */
async function keep(path: string, bytes: Uint8Array, format: string): Promise<void> {
	try {
		await writeWhole(path, bytes);
	} catch (e) {
		throw noRoom(e) ? comicWords.full(format) : unread(e, format);
	}
}

/** What libarchive said, as a refusal: a passphrase is a locked file, the rest is damage. */
function refusal(e: unknown, format: string): ComicError {
	if (e instanceof ComicError) return e;
	const said = e instanceof Error ? e.message : String(e);
	return /encrypt|passphrase|password/i.test(said)
		? comicWords.locked(format)
		: comicWords.broken(format);
}

/**
 * Unpacks the archive at `path` into `dir` (archive/cache.ts' `Unpack`): its
 * pages placed, each named by `pageName` at its place in the archive so that
 * a page already in reading order is never renamed, their names in the
 * archive's order, and its ComicInfo.xml when `info` is asked and it has one
 * at its top. `format` is the word the reader is told it by (CBR, 7Z, CBT).
 */
export function wasmUnpack(format: string, info: boolean): Unpack {
	const unpack: Unpack = async (path, dir) => {
		const deadline = Date.now() + LIMITS.ms;
		const tick = slicer(deadline, () => comicWords.slow(format));
		let fh: FileHandle | null = null;
		let lib: LibarchiveWasm | null = null;
		let at = 0;
		let buf = 0;
		let archive = 0;
		try {
			let length = 0;
			// The file into the decoder's memory: what fails here is the read, not the archive.
			try {
				fh = await open(path, 'r');
				length = (await fh.stat()).size;
				// Refused before it is read: it could never fit.
				if (length >= HEAP_MAX) throw comicWords.large(format);
				lib = await instance();
				at = lib.module._malloc(length) as number;
				buf = lib.module._malloc(CHUNK) as number;
				if (!at || !buf) throw comicWords.large(format);
				// Straight into the decoder's memory, a slice at a time, never whole
				// in a copy of JavaScript's beside it: at its peak the file is held
				// once, plus a slice. `HEAPU8` is asked again for every read, since a
				// growth of the module's memory replaces its buffer; nothing runs in
				// this instance while a read is under way, so none grows it then.
				for (let got = 0; got < length;) {
					const { bytesRead } = await fh.read(
						lib.module.HEAPU8 as Uint8Array,
						at + got,
						Math.min(READ, length - got),
						got
					);
					// The file grew shorter since it was measured: what is left is no archive.
					if (bytesRead === 0) throw comicWords.broken(format);
					got += bytesRead;
					await tick();
				}
			} catch (e) {
				throw unread(e, format);
			}
			const mod = lib.module;
			archive = lib.read_new_memory(at, length);
			const names: string[] = [];
			let total = 0;
			let members = 0;
			for (;;) {
				const entry = lib.read_next_entry(archive);
				if (!entry) {
					// A RAR 5 with a password stops at its first header, and says only this.
					if (lib.read_has_encrypted_entries(archive) > 0) throw comicWords.locked(format);
					if (!endedWell(lib, archive, members)) throw comicWords.broken(format);
					break;
				}
				members += 1;
				if (lib.entry_is_encrypted(entry)) throw comicWords.locked(format);
				const name = lib.entry_pathname(entry) ?? '';
				const regular = (lib.entry_filetype(entry) & TYPE_MASK) === REGULAR;
				const page = regular && isPage(name);
				const comicInfo = info && regular && isComicInfo(name);
				if (page && names.length >= LIMITS.pages) throw comicWords.large(format);
				const kept: Uint8Array[] = [];
				let size = 0;
				// Read whole, whatever it is: skipping a member decodes it all the same,
				// in one call no slice or limit could stop.
				for (;;) {
					const n = lib.read_data(archive, buf, CHUNK);
					if (n === 0) break;
					total += n;
					size += n;
					if (total > LIMITS.bytes) throw comicWords.large(format);
					if (page || (comicInfo && size <= INFO_MAX))
						kept.push((mod.HEAPU8 as Uint8Array).slice(buf, buf + n));
					await tick();
				}
				if (page) {
					await keep(join(dir, pageName(names.length, name)), Buffer.concat(kept), format);
					names.push(name);
				} else if (comicInfo && size <= INFO_MAX)
					await keep(infoPath(dir), Buffer.concat(kept), format);
				await tick();
			}
			return names;
		} catch (e) {
			throw refusal(e, format);
		} finally {
			if (lib) {
				try {
					if (archive) lib.read_free(archive);
				} catch {
					// Its memory goes with the instance either way.
				}
				if (buf) lib.module._free(buf);
				if (at) lib.module._free(at);
			}
			await fh?.close();
		}
	};
	return Object.assign(unpack, { placed: true as const });
}
