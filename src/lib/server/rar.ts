import { spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join } from './fspath.ts';
import { formatOf } from './archive/format.ts';
import { ComicError, isPage, LIMITS, unpacked as unpackedWith } from './archive/cache.ts';

export { comicCache, ComicError, LIMITS } from './archive/cache.ts';

/**
 * A comic in a RAR (`.cbr`) read on a computer with `bsdtar` (doc/IMPORT-FORMATS.md, "A CBR"),
 * unpacked to the comics cache (archive/cache.ts, which keeps the limits and the folder).
 *
 * The archive is a download's word, not a fact:
 *
 * - bsdtar is never asked to write a file. It turns the archive into a tar on its output,
 *   which is read here, and a page is written under a number.
 * - It is started with a list of arguments and no shell, on an absolute path, so no name
 *   is read as an option, and only on a file that starts as a RAR does: bsdtar reads
 *   formats that name other files of the disk.
 * - It has a time limit, and is killed past it.
 */

export class NoTool extends ComicError {
	constructor() {
		super('THIS COMPUTER CAN’T OPEN A CBR: IT HAS NO bsdtar. THE FILE IS STILL THERE.', 'tool');
	}
}
const NOT_READ =
	'THIS CBR DOESN’T OPEN: IT IS DAMAGED, LOCKED OR TOO LARGE. THE FILE IS STILL THERE.';

const tool = () => process.env.BSDTAR || 'bsdtar';

/** RAR 4 and RAR 5 both start `Rar!\x1a\x07` (archive/format.ts). */
export const isRar = (head: Uint8Array): boolean => formatOf(head) === 'rar';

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

/** The comic's pages, unpacked by bsdtar: a folder and its files in reading order. */
export const unpacked = (path: string) => unpackedWith(path, bsdtarUnpack);

/** One bsdtar run turning the RAR at `path` into pages in `dir` (archive/cache.ts' `Unpack`). */
function bsdtarUnpack(path: string, dir: string): Promise<string[]> {
	return run(['-cf', '-', '--format', 'pax', `@${path}`], (out) => writePages(out, dir));
}
