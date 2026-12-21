/**
 * The bundle's logs (doc/LOGS.md, "The logs"): `logs/tsundoku.log`,
 * `engine.log`, `flaresolverr.log` in the data folder. Every line stamped
 * with when and how loud, and each file rotated before it grows past 5 MB,
 * four old ones kept (`tsundoku.log.1` the newest), so a friend's disk never
 * fills with them. Written synchronously: a few lines a second at most, and a
 * line is on disk before a crash can lose it.
 */
import type { ChildProcess } from 'node:child_process';
import { appendFileSync, existsSync, renameSync, rmSync, statSync } from 'node:fs';
import { StringDecoder } from 'node:string_decoder';

export type Level = 'INFO' | 'ERROR';

export const MAX_BYTES = 5 * 1024 * 1024;
export const KEEP = 4;
/** How many lines `Log.last` holds. */
export const LAST = 12;

/** One line as it's written: `2026-10-30T18:03:23.487Z INFO  text`. */
export const stamp = (at: Date, level: Level, text: string) =>
	`${at.toISOString()} ${level.padEnd(5)} ${text}\n`;

// Plain fields, never constructor parameter properties (`readonly file` in the
// signature): the bundle runs this with Node's own type stripping, which
// refuses them, and 2026.10.30.8's launcher died on it before starting
// anything (tests/strip-types.spec.ts guards every module the bundle runs).
export class Log {
	readonly file: string;
	private o: { max?: number; keep?: number; now?: () => Date };
	private size: number;
	/** A child's last lines, whole as the file has them: what the launcher shows when one stops. */
	readonly last: string[] = [];
	/** What came without its line's end yet, per level. */
	private partial: Record<Level, string> = { INFO: '', ERROR: '' };
	/**
	 * A child's bytes, decoded as UTF-8 across chunks, one decoder per level:
	 * a pipe read ends wherever it ends, often inside a character, and that
	 * character decoded on its own came out as U+FFFD.
	 */
	private decoders: Record<Level, StringDecoder> = {
		INFO: new StringDecoder('utf8'),
		ERROR: new StringDecoder('utf8')
	};

	constructor(file: string, o: { max?: number; keep?: number; now?: () => Date } = {}) {
		this.file = file;
		this.o = o;
		this.size = existsSync(file) ? statSync(file).size : 0;
	}

	line(level: Level, text: string) {
		const s = stamp(this.o.now?.() ?? new Date(), level, text);
		// In bytes, as the file is: a Japanese character is one in `length` and
		// three on disk, so counting characters let a file pass its size.
		const bytes = Buffer.byteLength(s);
		if (this.size + bytes > (this.o.max ?? MAX_BYTES) && this.size > 0) this.rotate();
		appendFileSync(this.file, s);
		this.size += bytes;
	}

	/**
	 * A child's output, as it comes: whole lines stamped, a partial one kept for
	 * the next chunk, and the bytes of a character cut short kept too. A string
	 * (the launcher's own lines) is whole already and goes straight through.
	 */
	write(level: Level, chunk: Buffer | string) {
		const text = typeof chunk === 'string' ? chunk : this.decoders[level].write(chunk);
		const lines = (this.partial[level] + text).split(/\r?\n/);
		this.partial[level] = lines.pop() ?? '';
		for (const l of lines) if (l.length) this.said(level, l);
	}

	/** One line of a child's. */
	private said(level: Level, text: string) {
		this.line(level, text);
		this.last.push(text);
		if (this.last.length > LAST) this.last.shift();
	}

	/**
	 * What a child left without its line's end, as a line: the last thing a
	 * crash prints is often cut short, and usually says why. A character cut
	 * short with it is U+FFFD. Nothing held, nothing written.
	 */
	flush(level: Level) {
		const rest = this.partial[level] + this.decoders[level].end();
		this.partial[level] = '';
		if (rest.length) this.said(level, rest);
	}

	/** tsundoku.log -> .1 -> .2 ... the oldest past `keep` deleted. */
	private rotate() {
		const keep = this.o.keep ?? KEEP;
		rmSync(`${this.file}.${keep}`, { force: true });
		for (let i = keep - 1; i >= 1; i--)
			if (existsSync(`${this.file}.${i}`)) renameSync(`${this.file}.${i}`, `${this.file}.${i + 1}`);
		renameSync(this.file, `${this.file}.1`);
		this.size = 0;
	}
}

/** How long a child's pipes are read on after it exits, when something it started still holds them. */
export const DRAIN_MS = 300;

/**
 * A child's output to its log, and [ended] once it has exited and all it wrote
 * has been read, its last half line kept. Not at `exit` alone: Node can say a
 * child exited before its pipes' last bytes were read, which are a crash's last
 * words. Nor at `close` alone: a process the child started (a browser, a
 * private Xvfb) can hold a pipe open for as long as it runs, so past DRAIN_MS
 * the end is taken as it stands. A child that never started has no end: its
 * `error` says so.
 */
export function follow(
	child: Pick<ChildProcess, 'stdout' | 'stderr' | 'once'>,
	log: Log,
	ended: (code: number | null) => void
) {
	child.stdout?.on('data', (c: Buffer) => log.write('INFO', c));
	child.stderr?.on('data', (c: Buffer) => log.write('ERROR', c));
	let over = false;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const end = (code: number | null) => {
		if (over) return;
		over = true;
		clearTimeout(timer);
		log.flush('INFO');
		log.flush('ERROR');
		ended(code);
	};
	child.once('exit', (code) => {
		timer = setTimeout(() => end(code), DRAIN_MS);
		child.once('close', () => end(code));
	});
}
