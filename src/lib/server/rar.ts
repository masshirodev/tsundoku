import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readdir, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { dataPaths } from './data-dirs.ts';
import { join } from './fspath.ts';

/**
 * A comic in a RAR (`.cbr`), read with `bsdtar` (doc/IMPORT-FORMATS.md, "Loose comics"). RAR has no
 * free writer and no small reader, and a solid one can't give its tenth page without the
 * nine before it, so the pages are unpacked once, to a cache, and read from there.
 *
 * The archive is a download's word, not a fact:
 *
 * - bsdtar is never asked to write a file. It turns the archive into a tar on its output,
 *   which is read here, and a page is written under a number. No name of the archive's
 *   ever reaches the disk: not `..`, not an absolute one, not a link.
 * - It is started with a list of arguments and no shell, on an absolute path, so no name
 *   is read as an option, and only on a file that starts as a RAR does: bsdtar reads
 *   formats that name other files of the disk.
 * - It has a time limit, and a comic has a limit of pages and of bytes.
 * - Pages are unpacked into a folder of their own and it is renamed when whole, so a run
 *   that was killed leaves nothing that looks like a comic.
 */

/** Said to the reader as it is (pages/index.ts). */
export class ComicError extends Error {}
export class NoTool extends ComicError {
	constructor() {
		super('THIS COMPUTER CAN’T OPEN A CBR: IT HAS NO bsdtar. THE FILE IS STILL THERE.');
	}
}
const NOT_READ =
	'THIS CBR DOESN’T OPEN: IT IS DAMAGED, LOCKED OR TOO LARGE. THE FILE IS STILL THERE.';

export const LIMITS = {
	pages: 5000,
	/** Of one comic, unpacked. */
	bytes: 2 * 1024 ** 3,
	/** Of one run of the program. */
	ms: 5 * 60_000,
	/** Of every comic kept unpacked: the ones opened longest ago go first. */
	cache: 4 * 1024 ** 3
};

const IMAGE = /\.(jpe?g|png|webp|gif|avif|jxl)$/i;
const tool = () => process.env.BSDTAR || 'bsdtar';
export const comicCache = () => join(dataPaths().covers, 'comics');

const natural = (a: string, b: string) =>
	a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' });
const isPage = (name: string) => IMAGE.test(name) && !/(^|\/)__MACOSX\//.test(name);

/** RAR 4 and RAR 5 both start `Rar!\x1a\x07`. */
export const isRar = (head: Uint8Array): boolean =>
	Buffer.from(head.subarray(0, 6)).toString('latin1') === 'Rar!\x1a\x07';

/** One run of bsdtar, its output handed to `read`. Any way it ends badly is a `ComicError`. */
async function run<T>(
	args: string[],
	read: (out: AsyncIterable<Buffer>) => Promise<T>
): Promise<T> {
	const p = spawn(tool(), args, {
		stdio: ['ignore', 'pipe', 'ignore'],
		// Names come out as UTF-8 whatever the server was started under.
		env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, LC_ALL: 'C.UTF-8' }
	});
	let late = false;
	const timer = setTimeout(() => {
		late = true;
		p.kill('SIGKILL');
	}, LIMITS.ms);
	const ended = new Promise<number | null>((resolve, reject) => {
		p.once('error', (e: NodeJS.ErrnoException) =>
			reject(e.code === 'ENOENT' || e.code === 'EACCES' ? new NoTool() : e)
		);
		p.once('close', (code) => resolve(code));
	});
	// Settled below in every case; unheard meanwhile it would end the process.
	ended.catch(() => {});
	try {
		const out = await read(p.stdout);
		if ((await ended) !== 0 || late) throw new ComicError(NOT_READ);
		return out;
	} catch (e) {
		p.kill('SIGKILL');
		// Without the program the output only closes: that is why, not what was read.
		await ended.catch((why: unknown) => {
			if (why instanceof ComicError) throw why;
		});
		throw e instanceof ComicError ? e : new ComicError(NOT_READ);
	} finally {
		clearTimeout(timer);
	}
}

/** How many pages it holds, from its headers alone. */
export function countPages(path: string): Promise<number> {
	return run(['-tf', path], async (out) => {
		let n = 0;
		let rest = '';
		for await (const c of out) {
			const lines = (rest + c.toString('utf8')).split('\n');
			rest = lines.pop()!.slice(-4096);
			n += lines.filter(isPage).length;
		}
		return n;
	});
}

/** Reads so many bytes at a time from a stream of any pieces. */
class Bytes {
	private at: AsyncIterator<Buffer>;
	private held: Buffer = Buffer.alloc(0);
	constructor(src: AsyncIterable<Buffer>) {
		this.at = src[Symbol.asyncIterator]();
	}
	/** The next piece, up to `max` bytes; null at the end. */
	async some(max: number): Promise<Buffer | null> {
		while (this.held.length === 0) {
			const r = await this.at.next();
			if (r.done) return null;
			this.held = r.value;
		}
		const out = this.held.subarray(0, max);
		this.held = this.held.subarray(out.length);
		return out;
	}
	/** Exactly `n` bytes, or it ended too soon. */
	async all(n: number): Promise<Buffer> {
		const out: Buffer[] = [];
		for (let left = n; left > 0;) {
			const b = await this.some(left);
			if (!b) throw new ComicError(NOT_READ);
			out.push(b);
			left -= b.length;
		}
		return Buffer.concat(out);
	}
	async skip(n: number): Promise<void> {
		for (let left = n; left > 0;) {
			const b = await this.some(left);
			if (!b) throw new ComicError(NOT_READ);
			left -= b.length;
		}
	}
}

const text = (b: Buffer) => b.toString('utf8').replace(/\0.*$/s, '');
/** A tar's number: octal, or base 256 for one too large for it. */
function numberIn(b: Buffer): number {
	if (b[0] & 0x80) return Number(BigInt(`0x${b.subarray(1).toString('hex')}`));
	return parseInt(text(b).trim() || '0', 8);
}
/** A pax header's `length key=value` records. */
function records(b: Buffer): Map<string, string> {
	const out = new Map<string, string>();
	for (let at = 0; at < b.length;) {
		const space = b.indexOf(0x20, at);
		const length = Number(b.subarray(at, space).toString('latin1'));
		if (space < 0 || !Number.isInteger(length) || length <= 0) break;
		const line = b.subarray(space + 1, at + length - 1).toString('utf8');
		out.set(line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1));
		at += length;
	}
	return out;
}

/** The pages of a tar, written into `dir` under numbers; their names, in the tar's order. */
async function writePages(src: AsyncIterable<Buffer>, dir: string): Promise<string[]> {
	const tar = new Bytes(src);
	const names: string[] = [];
	let total = 0;
	let next = new Map<string, string>();
	for (;;) {
		const head = await tar.all(512);
		if (head.every((v) => v === 0)) break;
		const type = String.fromCharCode(head[156] || 0x30);
		const size = Number(next.get('size') ?? numberIn(head.subarray(124, 136)));
		const name =
			next.get('path') ??
			[text(head.subarray(345, 500)), text(head.subarray(0, 100))].filter(Boolean).join('/');
		total += size;
		if (!Number.isSafeInteger(size) || size < 0 || total > LIMITS.bytes)
			throw new ComicError(NOT_READ);
		const padding = (512 - (size % 512)) % 512;
		if (type === 'x') {
			if (size > 1024 * 1024) throw new ComicError(NOT_READ);
			next = records(await tar.all(size));
		} else {
			next = new Map();
			if (type === '0' && isPage(name)) {
				if (names.length >= LIMITS.pages) throw new ComicError(NOT_READ);
				await writeFile(join(dir, String(names.length)), await tar.all(size));
				names.push(name);
			} else await tar.skip(size);
		}
		await tar.skip(padding);
	}
	// What pads the end, so the program isn't left writing to nobody.
	while (await tar.some(65536));
	return names;
}

const files = async (dir: string): Promise<string[]> => (await readdir(dir)).sort();

/** One at a time: a scan's covers never unpack beside the comic being opened. */
let turn: Promise<unknown> = Promise.resolve();
const opening = new Map<string, Promise<{ dir: string; files: string[] }>>();

/** The comic's pages, unpacked: a folder and its files in reading order. */
export async function unpacked(path: string): Promise<{ dir: string; files: string[] }> {
	const s = await stat(path);
	const key = createHash('sha1')
		.update(`${path}\0${s.size}\0${Math.round(s.mtimeMs)}`)
		.digest('hex')
		.slice(0, 20);
	const dir = join(comicCache(), key);
	try {
		const held = await files(dir);
		// When it was last opened, which is what the cache forgets by.
		await utimes(dir, new Date(), new Date()).catch(() => {});
		return { dir, files: held };
	} catch {
		// Not unpacked, or forgotten since.
	}
	const busy = opening.get(key);
	if (busy) return busy;
	const job = turn.then(async () => {
		const partial = join(comicCache(), `${key}.${process.pid}.partial`);
		await rm(partial, { recursive: true, force: true });
		await mkdir(partial, { recursive: true });
		try {
			const names = await run(['-cf', '-', '--format', 'pax', `@${path}`], (out) =>
				writePages(out, partial)
			);
			const order = names.map((name, i) => ({ name, i })).sort((a, b) => natural(a.name, b.name));
			for (const [at, o] of order.entries())
				await rename(
					join(partial, String(o.i)),
					join(
						partial,
						`${String(at + 1).padStart(5, '0')}.${/[a-z0-9]+$/i.exec(o.name)![0].toLowerCase()}`
					)
				);
			await rm(dir, { recursive: true, force: true });
			await rename(partial, dir);
		} catch (e) {
			await rm(partial, { recursive: true, force: true });
			throw e;
		}
		await forget(key).catch(() => {});
		return { dir, files: await files(dir) };
	});
	turn = job.catch(() => {});
	opening.set(key, job);
	try {
		return await job;
	} finally {
		opening.delete(key);
	}
}

/** Keeps the cache under its limit, `but` aside: the comics opened longest ago go, and what a killed run left. */
async function forget(but: string): Promise<void> {
	const held: { path: string; at: number; bytes: number; whole: boolean }[] = [];
	for (const name of await readdir(comicCache())) {
		const path = join(comicCache(), name);
		let bytes = 0;
		for (const f of await readdir(path)) bytes += (await stat(join(path, f))).size;
		held.push({ path, at: (await stat(path)).mtimeMs, bytes, whole: !name.endsWith('.partial') });
	}
	let total = held.reduce((n, h) => n + h.bytes, 0);
	for (const h of held.sort((a, b) => a.at - b.at)) {
		if (h.path.endsWith(but)) continue;
		if (h.whole ? total <= LIMITS.cache : Date.now() - h.at < 60 * 60_000) continue;
		await rm(h.path, { recursive: true, force: true });
		total -= h.bytes;
	}
}
