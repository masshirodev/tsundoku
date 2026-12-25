import { open, readFile, stat, type FileHandle } from 'node:fs/promises';
import { inflateRaw, type ZlibOptions } from 'node:zlib';
import { cachedPage, ComicError, inTurn, LIMITS } from './cache.ts';
import type { EncryptFacts } from './pdf-password.ts';
import { comicWords } from './words.ts';

/**
 * A PDF read as pages (doc/IMPORT-FORMATS.md, "A PDF"), in every edition.
 *
 * A scanned comic's page is usually one JPEG drawn over the whole page, and
 * those bytes are the page, with nothing to draw and nothing lost. So each
 * page is first asked `pictureOf`, the one rule every reader uses, and a page
 * it takes is written as its JPEG. A page it refuses has to be drawn: a tab
 * and THIS PHONE draw it with pdf.js (pdf-draw.ts); a computer has no canvas
 * without a native module, so there a PDF with such a page is refused whole.
 * An encrypted PDF has no stream to take as it is: a tab and THIS PHONE ask
 * pdf.js its pages and draw every one, and a computer refuses it, as locked
 * only when it asks a password (pdf-password.ts).
 *
 * The file is never read whole. Only what the rule needs is read, by offset:
 * the trailer, the cross-reference, the page tree, each page's content and its
 * picture's dictionary. Only the pictures taken are copied out.
 */

/** A name, `/DCTDecode`. */
export class Name {
	readonly name: string;
	constructor(name: string) {
		this.name = name;
	}
}

/** `12 0 R`. */
export class Ref {
	readonly num: number;
	readonly gen: number;
	constructor(num: number, gen: number) {
		this.num = num;
		this.gen = gen;
	}
}

/** An operator in a page's content, `cm`, `Do`. */
class Op {
	readonly op: string;
	constructor(op: string) {
		this.op = op;
	}
}

/** A stream: its dictionary and where its bytes are in the file. */
export class Stream {
	readonly dict: Dict;
	readonly start: number;
	constructor(dict: Dict, start: number) {
		this.dict = dict;
		this.start = start;
	}
}

export type Dict = Map<string, PdfObj>;
export type PdfObj = number | boolean | null | Uint8Array | Name | Ref | Dict | Stream | PdfObj[];

/** The lexer ran off the bytes it was given: read more and parse again. */
class Short extends Error {}

/** Anything that says the file is not a whole PDF this reads. */
class Damaged extends Error {}

/** The facts took longer than `LIMITS.ms`: refused as any decode past it is. */
class Late extends Error {}

const WS = new Set([0, 9, 10, 12, 13, 32]);
const DELIM = new Set([...'()<>[]{}/%'].map((c) => c.charCodeAt(0)));

const latin1 = (b: Uint8Array) => {
	let s = '';
	for (const c of b) s += String.fromCharCode(c);
	return s;
};

class Lexer {
	readonly buf: Uint8Array;
	pos: number;
	/** Whether `buf` ends where the file does, so running off it is the end and not a short read. */
	readonly whole: boolean;
	constructor(buf: Uint8Array, pos = 0, whole = false) {
		this.buf = buf;
		this.pos = pos;
		this.whole = whole;
	}

	private short(): never {
		if (this.whole) throw new Damaged('ends inside an object');
		throw new Short();
	}

	skip(): void {
		for (;;) {
			if (this.pos >= this.buf.length) return;
			const c = this.buf[this.pos];
			if (WS.has(c)) this.pos++;
			else if (c === 0x25) {
				while (this.pos < this.buf.length && this.buf[this.pos] !== 10 && this.buf[this.pos] !== 13)
					this.pos++;
			} else return;
		}
	}

	/** The next token: a delimiter, a number, a keyword, or a string or name already read. */
	token(): string | number | Uint8Array | Name {
		this.skip();
		if (this.pos >= this.buf.length) this.short();
		const c = this.buf[this.pos];
		if (c === 0x28) return this.literal();
		if (c === 0x3c) {
			if (this.buf[this.pos + 1] === 0x3c) {
				this.pos += 2;
				return '<<';
			}
			if (this.pos + 1 >= this.buf.length) this.short();
			return this.hex();
		}
		if (c === 0x3e) {
			if (this.pos + 1 >= this.buf.length) this.short();
			if (this.buf[this.pos + 1] !== 0x3e) throw new Damaged('a stray >');
			this.pos += 2;
			return '>>';
		}
		if (c === 0x5b || c === 0x5d || c === 0x7b || c === 0x7d) {
			this.pos++;
			return String.fromCharCode(c);
		}
		if (c === 0x2f) {
			this.pos++;
			return new Name(this.word(true));
		}
		const w = this.word(false);
		if (w === '') throw new Damaged('an unexpected byte');
		if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(w)) return Number(w);
		return w;
	}

	private word(name: boolean): string {
		const start = this.pos;
		while (this.pos < this.buf.length) {
			const c = this.buf[this.pos];
			if (WS.has(c) || DELIM.has(c)) break;
			this.pos++;
		}
		// A word that reaches the end of a short read may go on past it.
		if (this.pos >= this.buf.length && !this.whole) this.short();
		const raw = latin1(this.buf.subarray(start, this.pos));
		return name
			? raw.replace(/#([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
			: raw;
	}

	private literal(): Uint8Array {
		const out: number[] = [];
		let depth = 0;
		this.pos++;
		for (;;) {
			if (this.pos >= this.buf.length) this.short();
			const c = this.buf[this.pos++];
			if (c === 0x5c) {
				if (this.pos >= this.buf.length) this.short();
				const e = this.buf[this.pos++];
				const simple: Record<number, number> = { 110: 10, 114: 13, 116: 9, 98: 8, 102: 12 };
				if (e in simple) out.push(simple[e]);
				else if (e >= 0x30 && e <= 0x37) {
					let v = e - 0x30;
					for (let i = 0; i < 2 && this.buf[this.pos] >= 0x30 && this.buf[this.pos] <= 0x37; i++)
						v = v * 8 + (this.buf[this.pos++] - 0x30);
					out.push(v & 255);
				} else if (e === 13) {
					if (this.buf[this.pos] === 10) this.pos++;
				} else if (e !== 10) out.push(e);
			} else if (c === 0x28) {
				depth++;
				out.push(c);
			} else if (c === 0x29) {
				if (depth === 0) return Uint8Array.from(out);
				depth--;
				out.push(c);
			} else out.push(c);
		}
	}

	private hex(): Uint8Array {
		this.pos++;
		let digits = '';
		for (;;) {
			if (this.pos >= this.buf.length) this.short();
			const c = this.buf[this.pos++];
			if (c === 0x3e) break;
			if (!WS.has(c)) digits += String.fromCharCode(c);
		}
		if (!/^[0-9a-fA-F]*$/.test(digits)) throw new Damaged('a bad hex string');
		if (digits.length % 2) digits += '0';
		return Uint8Array.from(digits.match(/../g) ?? [], (h) => parseInt(h, 16));
	}

	/** One object. In a page's content (`ops`) a keyword is an operator. */
	object(ops = false): PdfObj | Op {
		const t = this.token();
		return this.from(t, ops);
	}

	private from(t: ReturnType<Lexer['token']>, ops: boolean): PdfObj | Op {
		if (typeof t === 'number') {
			if (ops || !Number.isInteger(t) || t < 0) return t;
			// `12 0 R` is a reference; anything else leaves the number alone.
			const back = this.pos;
			try {
				const gen = this.token();
				if (typeof gen === 'number' && Number.isInteger(gen) && gen >= 0) {
					const r = this.token();
					if (r === 'R') return new Ref(t, gen);
				}
			} catch (e) {
				if (!(e instanceof Damaged)) throw e;
			}
			this.pos = back;
			return t;
		}
		if (t instanceof Uint8Array || t instanceof Name) return t;
		if (t === '[') {
			const out: PdfObj[] = [];
			for (;;) {
				this.skip();
				if (this.pos >= this.buf.length) this.short();
				if (this.buf[this.pos] === 0x5d) {
					this.pos++;
					return out;
				}
				const v = this.object(ops);
				if (v instanceof Op) throw new Damaged('an operator inside an array');
				out.push(v);
			}
		}
		if (t === '<<') {
			const out: Dict = new Map();
			for (;;) {
				const k = this.token();
				if (k === '>>') return out;
				if (!(k instanceof Name)) throw new Damaged('a dictionary key that is not a name');
				const v = this.object(ops);
				if (v instanceof Op) throw new Damaged('an operator inside a dictionary');
				out.set(k.name, v);
			}
		}
		if (t === 'true') return true;
		if (t === 'false') return false;
		if (t === 'null') return null;
		if (ops && typeof t === 'string' && t !== ']' && t !== '>>' && t !== '{' && t !== '}')
			return new Op(t);
		throw new Damaged(`an unexpected ${String(t)}`);
	}
}

type XrefEntry = { type: 1; offset: number } | { type: 2; stream: number; index: number };

const inflate = (data: Uint8Array, options: ZlibOptions): Promise<Buffer> =>
	new Promise((resolve, reject) =>
		inflateRaw(data, options, (e, out) => (e ? reject(e) : resolve(out)))
	);

/** The most a content, cross-reference or object stream may inflate to. */
const STREAM_MAX = 64 * 1024 * 1024;
/** The largest window read to parse one object or cross-reference section. */
const WINDOW_MAX = 32 * 1024 * 1024;

/** Undoes a PNG predictor (`/Predictor` 10 to 15) over rows of `columns` bytes. */
function unpredict(data: Uint8Array, columns: number, bpp: number): Uint8Array {
	const row = columns;
	const rows = Math.floor(data.length / (row + 1));
	const out = new Uint8Array(rows * row);
	for (let r = 0; r < rows; r++) {
		const filter = data[r * (row + 1)];
		const src = data.subarray(r * (row + 1) + 1, (r + 1) * (row + 1));
		const at = r * row;
		for (let i = 0; i < row; i++) {
			const left = i >= bpp ? out[at + i - bpp] : 0;
			const up = r > 0 ? out[at - row + i] : 0;
			const upLeft = r > 0 && i >= bpp ? out[at - row + i - bpp] : 0;
			let v = src[i];
			if (filter === 1) v += left;
			else if (filter === 2) v += up;
			else if (filter === 3) v += (left + up) >> 1;
			else if (filter === 4) {
				const p = left + up - upLeft;
				const pa = Math.abs(p - left);
				const pb = Math.abs(p - up);
				const pc = Math.abs(p - upLeft);
				v += pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
			} else if (filter !== 0) throw new Damaged('a bad predictor row');
			out[at + i] = v & 255;
		}
	}
	return out;
}

const nameOf = (o: PdfObj | undefined): string | null => (o instanceof Name ? o.name : null);
const isDict = (o: PdfObj | Op | undefined): o is Dict => o instanceof Map;
const num = (o: PdfObj | undefined): number | null => (typeof o === 'number' ? o : null);

/** A PDF opened for reading by offset. */
export class PdfFile {
	private readonly fh: FileHandle;
	readonly size: number;
	private readonly xref = new Map<number, XrefEntry>();
	trailer: Dict = new Map();
	private readonly objects = new Map<number, PdfObj>();
	private readonly objectStreams = new Map<number, Promise<Map<number, PdfObj>>>();
	/**
	 * The objects being read and the object streams being unpacked. One asked
	 * for again before it is done refers to itself (an object stream whose
	 * `/Length` is stored inside it), which would wait on itself for ever: as
	 * pdf.js' pending references do, it is damage.
	 */
	private readonly reading = new Set<number>();
	private readonly unpacking = new Set<number>();
	/** When reading has gone on too long, as `Date.now()` tells it. */
	private readonly deadline: number;

	private constructor(fh: FileHandle, size: number, deadline: number) {
		this.fh = fh;
		this.size = size;
		this.deadline = deadline;
	}

	/**
	 * Opens `path` and reads its trailer and cross-reference; a PDF this can't
	 * read that far is damaged. Past `deadline`, reading stops (`late`).
	 */
	static async open(path: string, deadline = Infinity): Promise<PdfFile> {
		const fh = await open(path, 'r');
		const file = new PdfFile(fh, (await fh.stat()).size, deadline);
		try {
			await file.readXref();
			return file;
		} catch (e) {
			await fh.close();
			throw e;
		}
	}

	private closed: Promise<void> | null = null;

	/** Closes the file; closed once, however many times it is asked. */
	close(): Promise<void> {
		return (this.closed ??= this.fh.close());
	}

	/** Checked between objects, sections and pages: a file built to take for ever is stopped. */
	late(): void {
		if (Date.now() > this.deadline) throw new Late();
	}

	/** Up to `length` bytes at `at`, fewer where the file ends. */
	async bytes(at: number, length: number): Promise<Uint8Array> {
		const len = Math.max(0, Math.min(length, this.size - at));
		const buf = Buffer.alloc(len);
		let got = 0;
		while (got < len) {
			const { bytesRead } = await this.fh.read(buf, got, len - got, at + got);
			if (bytesRead === 0) break;
			got += bytesRead;
		}
		return buf.subarray(0, got);
	}

	/**
	 * Parses at `at` with `parse`, reading a larger window each time the last
	 * ran short, up to `WINDOW_MAX`: the next step past 16 MiB would be 64 MiB,
	 * read and lexed on the server's one thread.
	 */
	private async parseAt<T>(at: number, parse: (lx: Lexer) => T | Promise<T>): Promise<T> {
		if (at < 0 || at >= this.size) throw new Damaged('an offset outside the file');
		for (let window = 4096; ; window = Math.min(window * 4, WINDOW_MAX)) {
			const buf = await this.bytes(at, window);
			try {
				return await parse(new Lexer(buf, 0, at + buf.length >= this.size));
			} catch (e) {
				if (!(e instanceof Short)) throw e;
				if (window >= WINDOW_MAX) throw new Damaged('an object too large to read');
			}
		}
	}

	private async readXref(): Promise<void> {
		const tail = await this.bytes(Math.max(0, this.size - 2048), 2048);
		const text = latin1(tail);
		const at = text.lastIndexOf('startxref');
		if (at < 0 || !/%%EOF/.test(text.slice(at))) throw new Damaged('no startxref at its end');
		const offset = Number(/^startxref\s+(\d+)/.exec(text.slice(at))?.[1]);
		if (!Number.isFinite(offset)) throw new Damaged('no startxref at its end');
		const seen = new Set<number>();
		let next: number | null = offset;
		let first = true;
		while (next !== null) {
			if (seen.has(next) || seen.size > 1000) throw new Damaged('a loop of cross-references');
			seen.add(next);
			this.late();
			const trailer = await this.readSection(next);
			if (first) this.trailer = trailer;
			first = false;
			const hybrid = num(trailer.get('XRefStm'));
			if (hybrid !== null) await this.readSection(hybrid);
			next = num(trailer.get('Prev'));
		}
		if (!(this.trailer.get('Root') instanceof Ref)) throw new Damaged('no catalog');
	}

	/** One cross-reference section, a table or a stream; an entry a later section gave is kept. */
	private async readSection(at: number): Promise<Dict> {
		const head = await this.bytes(at, 4);
		if (latin1(head) === 'xref') {
			return this.parseAt(at, (lx) => {
				lx.pos = 4;
				for (;;) {
					const t = lx.token();
					if (t === 'trailer') {
						const d = lx.object();
						if (!isDict(d)) throw new Damaged('a trailer that is not a dictionary');
						return d;
					}
					const count = lx.token();
					if (typeof t !== 'number' || typeof count !== 'number')
						throw new Damaged('a bad cross-reference table');
					for (let i = 0; i < count; i++) {
						const offset = lx.token();
						lx.token();
						const kind = lx.token();
						if (typeof offset !== 'number') throw new Damaged('a bad cross-reference entry');
						if (kind === 'n' && !this.xref.has(t + i) && offset > 0)
							this.xref.set(t + i, { type: 1, offset });
						else if (kind !== 'n' && kind !== 'f') throw new Damaged('a bad cross-reference entry');
					}
				}
			});
		}
		const { value } = await this.indirectAt(at, null);
		if (!(value instanceof Stream) || nameOf(value.dict.get('Type')) !== 'XRef')
			throw new Damaged('startxref names no cross-reference');
		const data = await this.decoded(value);
		const w = value.dict.get('W');
		if (!Array.isArray(w) || w.length !== 3 || w.some((x) => typeof x !== 'number' || x < 0))
			throw new Damaged('a bad cross-reference stream');
		const [w0, w1, w2] = w as number[];
		const size = num(value.dict.get('Size')) ?? 0;
		const index = value.dict.get('Index');
		const ranges = Array.isArray(index) ? (index as number[]) : [0, size];
		const field = (p: number, n: number, empty: number) => {
			if (n === 0) return empty;
			let v = 0;
			for (let i = 0; i < n; i++) v = v * 256 + data[p + i];
			return v;
		};
		let p = 0;
		for (let r = 0; r + 1 < ranges.length; r += 2) {
			for (let i = 0; i < ranges[r + 1]; i++) {
				if (p + w0 + w1 + w2 > data.length) throw new Damaged('a short cross-reference stream');
				const type = field(p, w0, 1);
				const a = field(p + w0, w1, 0);
				const b = field(p + w0 + w1, w2, 0);
				p += w0 + w1 + w2;
				const objNum = ranges[r] + i;
				if (this.xref.has(objNum)) continue;
				if (type === 1) this.xref.set(objNum, { type: 1, offset: a });
				else if (type === 2) this.xref.set(objNum, { type: 2, stream: a, index: b });
			}
		}
		return value.dict;
	}

	/** The object `N G obj … endobj` at `at`; `expect` is the number it must carry. */
	private indirectAt(at: number, expect: number | null): Promise<{ value: PdfObj }> {
		return this.parseAt(at, async (lx) => {
			const n = lx.token();
			lx.token();
			if (lx.token() !== 'obj' || typeof n !== 'number' || (expect !== null && n !== expect))
				throw new Damaged('the cross-reference points at another object');
			const value = lx.object();
			if (value instanceof Op) throw new Damaged('an operator outside a content stream');
			const back = lx.pos;
			const t = lx.token();
			if (t !== 'stream') {
				lx.pos = back;
				return { value };
			}
			if (!isDict(value)) throw new Damaged('a stream without a dictionary');
			// The data starts after the end of line that ends `stream`.
			if (lx.buf[lx.pos] === 13) lx.pos++;
			if (lx.buf[lx.pos] === 10) lx.pos++;
			return { value: new Stream(value, at + lx.pos) };
		});
	}

	/** What `o` is, its reference followed. */
	async resolve(o: PdfObj | undefined): Promise<PdfObj | undefined> {
		for (let hops = 0; o instanceof Ref; hops++) {
			if (hops > 32) throw new Damaged('a chain of references');
			o = await this.get(o.num);
		}
		return o;
	}

	private async get(n: number): Promise<PdfObj> {
		if (this.objects.has(n)) return this.objects.get(n)!;
		if (this.reading.has(n)) throw new Damaged('an object that refers to itself');
		this.late();
		this.reading.add(n);
		try {
			const entry = this.xref.get(n);
			let value: PdfObj = null;
			if (entry?.type === 1) value = (await this.indirectAt(entry.offset, n)).value;
			else if (entry?.type === 2) value = (await this.objectStream(entry.stream)).get(n) ?? null;
			this.objects.set(n, value);
			return value;
		} finally {
			this.reading.delete(n);
		}
	}

	private objectStream(n: number): Promise<Map<number, PdfObj>> {
		if (this.unpacking.has(n)) throw new Damaged('an object stream that refers to itself');
		let held = this.objectStreams.get(n);
		if (!held) {
			this.unpacking.add(n);
			held = (async () => {
				const s = await this.get(n);
				if (!(s instanceof Stream) || nameOf(s.dict.get('Type')) !== 'ObjStm')
					throw new Damaged('an object stream that is not one');
				const data = await this.decoded(s);
				const count = num(s.dict.get('N')) ?? 0;
				const first = num(s.dict.get('First')) ?? 0;
				const lx = new Lexer(data, 0, true);
				const pairs: [number, number][] = [];
				for (let i = 0; i < count; i++) {
					const objNum = lx.token();
					const off = lx.token();
					if (typeof objNum !== 'number' || typeof off !== 'number')
						throw new Damaged('a bad object stream');
					pairs.push([objNum, off]);
				}
				const out = new Map<number, PdfObj>();
				for (const [objNum, off] of pairs) {
					lx.pos = first + off;
					const v = lx.object();
					if (v instanceof Op) throw new Damaged('an operator in an object stream');
					out.set(objNum, v);
				}
				return out;
			})().finally(() => this.unpacking.delete(n));
			this.objectStreams.set(n, held);
		}
		return held;
	}

	/** A stream's length, which may be an object of its own. */
	async lengthOf(s: Stream): Promise<number> {
		const length = await this.resolve(s.dict.get('Length'));
		if (typeof length !== 'number' || length < 0 || s.start + length > this.size)
			throw new Damaged('a stream longer than the file');
		return length;
	}

	/** A stream's bytes as they are in the file. */
	async raw(s: Stream): Promise<Uint8Array> {
		return this.bytes(s.start, await this.lengthOf(s));
	}

	/** A stream's bytes with its filters undone: FlateDecode, with or without a PNG predictor, or none. */
	async decoded(s: Stream): Promise<Uint8Array> {
		const filters = await this.resolve(s.dict.get('Filter'));
		const list = filters === undefined ? [] : Array.isArray(filters) ? filters : [filters];
		let data = await this.raw(s);
		const names = list.map(nameOf);
		if (names.some((f) => f !== 'FlateDecode')) throw new Unsupported(names.join(' '));
		if (names.length > 1) throw new Unsupported(names.join(' '));
		if (names.length === 1) {
			// A zlib stream: its two-byte header, the deflated data, and a checksum
			// some writers leave out.
			const body = data.subarray(2);
			try {
				data = await inflate(body.subarray(0, body.length - 4), { maxOutputLength: STREAM_MAX });
			} catch {
				try {
					data = await inflate(body, { maxOutputLength: STREAM_MAX });
				} catch {
					throw new Damaged('a stream that does not inflate');
				}
			}
			const parms = await this.resolve(s.dict.get('DecodeParms'));
			const predictor = isDict(parms) ? (num(parms.get('Predictor')) ?? 1) : 1;
			if (predictor >= 10) {
				const colors = isDict(parms) ? (num(parms.get('Colors')) ?? 1) : 1;
				const bits = isDict(parms) ? (num(parms.get('BitsPerComponent')) ?? 8) : 8;
				const columns = isDict(parms) ? (num(parms.get('Columns')) ?? 1) : 1;
				const bpp = Math.max(1, Math.ceil((colors * bits) / 8));
				data = unpredict(data, Math.ceil((columns * colors * bits) / 8), bpp);
			} else if (predictor !== 1) throw new Unsupported(`predictor ${predictor}`);
		}
		return data;
	}

	/**
	 * The trailer's `/Encrypt`, read as the password check needs it. Its
	 * strings, and the trailer's `/ID`, are the ones a PDF never encrypts.
	 */
	async encryption(): Promise<EncryptFacts> {
		const d = await this.resolve(this.trailer.get('Encrypt'));
		if (!isDict(d)) throw new Damaged('an /Encrypt that is not a dictionary');
		const str = async (k: string) => {
			const v = await this.resolve(d.get(k));
			return v instanceof Uint8Array ? v : null;
		};
		const n = async (o: PdfObj | undefined) => num(await this.resolve(o));
		const v = await n(d.get('V'));
		let length = await n(d.get('Length'));
		// Version 4 may give the key's length in its stream filter alone, and
		// some writers give it there in bytes; pdf.js reads it the same way.
		if (length === null && v === 4) {
			const cf = await this.resolve(d.get('CF'));
			const stmf = nameOf(d.get('StmF'));
			const handler = isDict(cf) && stmf ? await this.resolve(cf.get(stmf)) : undefined;
			length = (isDict(handler) ? await n(handler.get('Length')) : null) ?? 128;
			if (length < 40) length *= 8;
		}
		const ids = await this.resolve(this.trailer.get('ID'));
		const first = Array.isArray(ids) ? await this.resolve(ids[0]) : undefined;
		return {
			filter: nameOf(await this.resolve(d.get('Filter'))),
			v,
			r: await n(d.get('R')),
			length,
			o: await str('O'),
			u: await str('U'),
			p: await n(d.get('P')),
			encryptMetadata: (await this.resolve(d.get('EncryptMetadata'))) !== false,
			id: first instanceof Uint8Array ? first : null
		};
	}

	/** The pages in order, each with what it inherits. */
	async pages(): Promise<PageNode[]> {
		const root = await this.resolve(this.trailer.get('Root'));
		if (!isDict(root)) throw new Damaged('no catalog');
		const out: PageNode[] = [];
		const seen = new Set<number>();
		const walk = async (ref: PdfObj | undefined, inherited: Inherited, depth: number) => {
			if (depth > 64) throw new Damaged('a page tree too deep');
			this.late();
			if (ref instanceof Ref) {
				if (seen.has(ref.num)) throw new Damaged('a loop in the page tree');
				seen.add(ref.num);
			}
			const node = await this.resolve(ref);
			if (!isDict(node)) throw new Damaged('a page that is not a dictionary');
			const here: Inherited = { ...inherited };
			for (const k of ['Resources', 'MediaBox', 'CropBox', 'Rotate'] as const)
				if (node.has(k)) here[k] = node.get(k);
			const kids = await this.resolve(node.get('Kids'));
			if (nameOf(node.get('Type')) === 'Pages' || Array.isArray(kids)) {
				if (!Array.isArray(kids)) throw new Damaged('a page tree without its kids');
				for (const kid of kids) {
					await walk(kid, here, depth + 1);
					if (out.length > LIMITS.pages) return;
				}
			} else out.push({ dict: node, ...here });
		};
		await walk(root.get('Pages'), {}, 0);
		return out;
	}
}

/** A filter or a form this reader does not undo: not damage, only something it leaves to drawing. */
class Unsupported extends Error {}

type Inherited = {
	Resources?: PdfObj;
	MediaBox?: PdfObj;
	CropBox?: PdfObj;
	Rotate?: PdfObj;
};
export type PageNode = Inherited & { dict: Dict };

/** A page's picture, taken as it is: where its JPEG is in the file, and its size in pixels. */
export type Picture = { start: number; length: number; width: number; height: number };

/**
 * What a page is, by the one rule: `picture` when the page is one JPEG over
 * the whole of it, else null with `why` it has to be drawn. `w` and `h` are
 * its size in points, turned as `/Rotate` turns it.
 */
export type PageFacts = { w: number; h: number; picture: Picture | null; why: string | null };

const box = async (pdf: PdfFile, o: PdfObj | undefined): Promise<number[] | null> => {
	const v = await pdf.resolve(o);
	if (!Array.isArray(v) || v.length !== 4) return null;
	const n: number[] = [];
	for (const x of v) {
		const r = await pdf.resolve(x);
		if (typeof r !== 'number') return null;
		n.push(r);
	}
	return [Math.min(n[0], n[2]), Math.min(n[1], n[3]), Math.max(n[0], n[2]), Math.max(n[1], n[3])];
};

/** How far a picture's edge may be from the page's, in points: a writer's rounding, not a margin. */
const EDGE = 1;

/** The JPEG's own facts, from its frame header: its size and how many colour components. */
export function jpegFrame(
	head: Uint8Array
): { width: number; height: number; components: number } | null {
	if (head[0] !== 0xff || head[1] !== 0xd8) return null;
	let p = 2;
	while (p + 4 <= head.length) {
		if (head[p] !== 0xff) return null;
		const marker = head[p + 1];
		if (marker === 0xff) {
			p++;
			continue;
		}
		const len = (head[p + 2] << 8) | head[p + 3];
		// SOF0 to SOF15, save DHT (C4), JPG (C8) and DAC (CC).
		if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
			if (p + 10 > head.length) return null;
			return {
				height: (head[p + 5] << 8) | head[p + 6],
				width: (head[p + 7] << 8) | head[p + 8],
				components: head[p + 9]
			};
		}
		if (marker === 0xd9 || marker === 0xda) return null;
		p += 2 + len;
	}
	return null;
}

/**
 * The Orientation (EXIF tag 0x0112) a JPEG's APP1 `Exif` block gives, 1 when
 * it gives none, or null when `head` doesn't hold the markers up to the scan,
 * or holds an `Exif` block it can't read whole: a browser turns a JPEG by it,
 * and a PDF's page never does.
 */
export function jpegOrientation(head: Uint8Array): number | null {
	if (head[0] !== 0xff || head[1] !== 0xd8) return null;
	let orientation = 1;
	let p = 2;
	while (p + 4 <= head.length) {
		if (head[p] !== 0xff) return null;
		const marker = head[p + 1];
		if (marker === 0xff) {
			p++;
			continue;
		}
		// The scan's start: no block after it changes how the picture is shown.
		if (marker === 0xda) return orientation;
		if (marker === 0xd9) return null;
		const len = (head[p + 2] << 8) | head[p + 3];
		const end = p + 2 + len;
		if (marker === 0xe1 && latin1(head.subarray(p + 4, p + 10)) === 'Exif\0\0') {
			if (end > head.length) return null;
			const found = exifOrientation(head.subarray(p + 10, end));
			if (found === null) return null;
			orientation = found;
		}
		p = end;
	}
	return null;
}

/** The Orientation in a TIFF structure's first directory, 1 when it has none, null when it can't be read. */
function exifOrientation(tiff: Uint8Array): number | null {
	// The byte order and the first directory's offset: a block cut shorter
	// can't be followed, and DataView would throw past its end.
	if (tiff.length < 8) return null;
	const order = latin1(tiff.subarray(0, 4));
	const little = order === 'II*\0';
	if (!little && order !== 'MM\0*') return null;
	const view = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength);
	const ifd = view.getUint32(4, little);
	if (ifd + 2 > tiff.length) return null;
	const count = view.getUint16(ifd, little);
	if (ifd + 2 + count * 12 > tiff.length) return null;
	for (let i = 0; i < count; i++) {
		const at = ifd + 2 + i * 12;
		// A SHORT, its value in the entry's first two bytes.
		if (view.getUint16(at, little) === 0x0112) return view.getUint16(at + 8, little);
	}
	return 1;
}

/** A 3×3 affine matrix as PDF writes it, `[a b c d e f]`. */
type Matrix = [number, number, number, number, number, number];
const times = (m: Matrix, n: Matrix): Matrix => [
	m[0] * n[0] + m[1] * n[2],
	m[0] * n[1] + m[1] * n[3],
	m[2] * n[0] + m[3] * n[2],
	m[2] * n[1] + m[3] * n[3],
	m[4] * n[0] + m[5] * n[2] + n[4],
	m[4] * n[1] + m[5] * n[3] + n[5]
];

/** Operators that paint nothing and change nothing painted: marked content. */
const QUIET = new Set(['BMC', 'BDC', 'EMC', 'MP', 'DP']);

type Drawn = { name: string; m: Matrix };

/**
 * The one thing a page's content draws, with the matrix it is drawn under, or
 * why it is not one picture alone: any operator that paints or changes how
 * painting looks, beside the saves, restores and matrices, refuses it.
 */
function onePicture(content: Uint8Array): Drawn | string {
	const lx = new Lexer(content, 0, true);
	const stack: Matrix[] = [];
	let ctm: Matrix = [1, 0, 0, 1, 0, 0];
	let operands: (PdfObj | Op)[] = [];
	let drawn: Drawn | null = null;
	for (;;) {
		lx.skip();
		if (lx.pos >= content.length) break;
		const t = lx.object(true);
		if (!(t instanceof Op)) {
			operands.push(t);
			continue;
		}
		const op = t.op;
		if (op === 'q') stack.push(ctm);
		else if (op === 'Q') {
			const back = stack.pop();
			if (!back) return 'an unbalanced Q';
			ctm = back;
		} else if (op === 'cm') {
			if (operands.length !== 6 || operands.some((x) => typeof x !== 'number')) return 'a bad cm';
			ctm = times(operands as Matrix, ctm);
		} else if (op === 'Do') {
			const n = operands[0];
			if (drawn || !(n instanceof Name)) return 'more than one thing drawn';
			drawn = { name: n.name, m: ctm };
		} else if (!QUIET.has(op)) return `something else painted (${op})`;
		operands = [];
	}
	return drawn ?? 'no picture';
}

/**
 * The picture rule (doc/IMPORT-FORMATS.md, "A PDF"): the page is taken as its
 * one picture's bytes only when those bytes are exactly what the page shows.
 * Every other page is refused, with why, to be drawn:
 *
 * - anything else on the page: another operator, a second picture, an
 *   annotation that draws itself;
 * - a `/Rotate`;
 * - a picture smaller than the page, moved, turned, flipped, sheared or stretched;
 * - an `/SMask`, a `/Mask`, an image mask, a `/Decode` array or `/DecodeParms`
 *   (a `/ColorTransform` changes how the PDF decodes it, not how a browser does);
 * - a JPEG whose EXIF gives an orientation other than upright (a browser turns
 *   it, a page doesn't), or whose orientation can't be told from its first bytes;
 * - a CMYK JPEG, or colours other than grey or RGB;
 * - a filter other than `DCTDecode` alone.
 */
export async function pictureOf(pdf: PdfFile, page: PageNode): Promise<PageFacts> {
	const media = await box(pdf, page.MediaBox);
	if (!media) throw new Damaged('a page without its size');
	const crop = (await box(pdf, page.CropBox)) ?? media;
	const area = [
		Math.max(media[0], crop[0]),
		Math.max(media[1], crop[1]),
		Math.min(media[2], crop[2]),
		Math.min(media[3], crop[3])
	];
	if (area[2] <= area[0] || area[3] <= area[1]) area.splice(0, 4, ...media);
	const rotate = (((num(await pdf.resolve(page.Rotate)) ?? 0) % 360) + 360) % 360;
	const pw = area[2] - area[0];
	const ph = area[3] - area[1];
	const turned = rotate === 90 || rotate === 270;
	const facts = (why: string): PageFacts => ({
		w: turned ? ph : pw,
		h: turned ? pw : ph,
		picture: null,
		why
	});
	if (rotate !== 0) return facts('rotated');

	const annots = await pdf.resolve(page.dict.get('Annots'));
	if (Array.isArray(annots))
		for (const a of annots) {
			const d = await pdf.resolve(a);
			if (isDict(d) && d.has('AP')) return facts('an annotation that draws');
		}

	let content: Uint8Array;
	try {
		const c = await pdf.resolve(page.dict.get('Contents'));
		const parts = Array.isArray(c) ? c : c === undefined || c === null ? [] : [c];
		const chunks: Uint8Array[] = [];
		for (const part of parts) {
			const s = await pdf.resolve(part);
			if (!(s instanceof Stream)) throw new Damaged('content that is not a stream');
			chunks.push(await pdf.decoded(s), Uint8Array.of(10));
		}
		content = Buffer.concat(chunks);
	} catch (e) {
		if (e instanceof Unsupported) return facts('content in another filter');
		throw e;
	}

	let drawn: Drawn | string;
	try {
		drawn = onePicture(content);
	} catch (e) {
		// Content this lexer can't follow may still be content pdf.js draws.
		if (e instanceof Damaged) return facts('content this reader does not follow');
		throw e;
	}
	if (typeof drawn === 'string') return facts(drawn);

	const resources = await pdf.resolve(page.Resources);
	const xobjects = isDict(resources) ? await pdf.resolve(resources.get('XObject')) : undefined;
	const image = isDict(xobjects) ? await pdf.resolve(xobjects.get(drawn.name)) : undefined;
	if (!(image instanceof Stream)) return facts('a picture that is not there');
	const d = image.dict;
	if (nameOf(d.get('Subtype')) !== 'Image') return facts('a form, not a picture');
	const filter = await pdf.resolve(d.get('Filter'));
	const only = Array.isArray(filter) ? (filter.length === 1 ? filter[0] : null) : filter;
	if (nameOf(await pdf.resolve(only as PdfObj)) !== 'DCTDecode') return facts('not a JPEG alone');
	if (d.has('SMask') || d.has('Mask')) return facts('a mask');
	if ((await pdf.resolve(d.get('ImageMask'))) === true) return facts('an image mask');
	if (d.has('Decode')) return facts('a Decode array');
	if (d.has('DecodeParms')) return facts('JPEG decode parameters');
	if ((await pdf.resolve(d.get('BitsPerComponent'))) !== 8) return facts('not 8 bits a colour');
	const space = await pdf.resolve(d.get('ColorSpace'));
	const plain = nameOf(space);
	if (plain !== 'DeviceRGB' && plain !== 'DeviceGray') {
		// An ICC profile of one or three components is grey or RGB as a JPEG shows it.
		const icc =
			Array.isArray(space) && space.length === 2 && nameOf(space[0]) === 'ICCBased'
				? await pdf.resolve(space[1])
				: undefined;
		const n = icc instanceof Stream ? await pdf.resolve(icc.dict.get('N')) : null;
		if (n !== 1 && n !== 3) return facts('colours other than grey or RGB');
	}
	const length = await pdf.lengthOf(image);
	const head = await pdfHead(pdf, image);
	const frame = jpegFrame(head);
	if (!frame) return facts('a JPEG that does not say its size');
	const orientation = jpegOrientation(head);
	if (orientation === null) return facts('a JPEG whose orientation this can’t tell');
	if (orientation !== 1) return facts('a JPEG its EXIF turns');
	if (frame.components !== 1 && frame.components !== 3) return facts('a CMYK JPEG');
	if (
		frame.width !== (await pdf.resolve(d.get('Width'))) ||
		frame.height !== (await pdf.resolve(d.get('Height')))
	)
		return facts('a JPEG of another size than it says');

	// The picture's unit square must land exactly on the page, upright.
	const [a, b, c, dd, e, f] = drawn.m;
	if (b !== 0 || c !== 0 || a <= 0 || dd <= 0) return facts('a turned, flipped or sheared picture');
	const near = (x: number, y: number) => Math.abs(x - y) <= EDGE;
	if (!near(e, area[0]) || !near(f, area[1]) || !near(e + a, area[2]) || !near(f + dd, area[3]))
		return facts('a picture smaller than the page, or moved');
	if (Math.abs(frame.width / frame.height / (pw / ph) - 1) > 0.01)
		return facts('a stretched picture');

	return {
		w: pw,
		h: ph,
		picture: { start: image.start, length, width: frame.width, height: frame.height },
		why: null
	};
}

/** The first bytes of a picture's stream, enough for its frame header in all but odd files. */
async function pdfHead(pdf: PdfFile, s: Stream): Promise<Uint8Array> {
	return pdf.bytes(s.start, Math.min(await pdf.lengthOf(s), 65536));
}

/**
 * Draws page `index` (0-based) of the PDF at `path` at `size`; a tab's and
 * THIS PHONE's (pdf-draw.ts). `signal` stops a page that has drawn too long.
 */
export type Draw = (
	path: string,
	index: number,
	size: { w: number; h: number },
	signal: AbortSignal
) => Promise<{ bytes: Uint8Array; type: string }>;

/** The longest side a drawn page may have: Chromium refuses a canvas much past it (doc/PARITY.md, HIGHLIGHT). */
export const SIDE_MAX = 16384;
/** A drawn page's pixels per point: 144 dots an inch. */
export const SCALE = 2;

/** The size a page of `w` × `h` points is drawn at: `SCALE` pixels a point, its longer side at most `SIDE_MAX`. */
export function drawSize(w: number, h: number): { w: number; h: number } {
	const scale = Math.min(SCALE, SIDE_MAX / Math.max(w, h));
	return { w: Math.max(1, Math.round(w * scale)), h: Math.max(1, Math.round(h * scale)) };
}

const EXT: Record<string, string> = {
	'image/jpeg': 'jpg',
	'image/png': 'png',
	'image/webp': 'webp'
};
const TYPE: Record<string, string> = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

/**
 * Each page's size in points of an encrypted PDF, turned as it is turned,
 * told by pdf.js (pdf-draw.ts), which decrypts one that asks no password and
 * refuses one that does as locked: a tab's and THIS PHONE's.
 */
export type Measure = (path: string, signal: AbortSignal) => Promise<{ w: number; h: number }[]>;

/**
 * `run` given until `ms` have passed: then its signal is aborted and it is
 * refused as too large, whether it heeds the signal or not. What it throws
 * that is not already a reader's word is damage.
 */
async function inTime<T>(ms: number, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
	const stop = new AbortController();
	const timer = setTimeout(() => stop.abort(), Math.max(0, ms));
	const late = new Promise<never>((_, reject) =>
		stop.signal.addEventListener('abort', () => reject(comicWords.slow('PDF')), { once: true })
	);
	try {
		return await Promise.race([run(stop.signal), late]);
	} catch (e) {
		if (stop.signal.aborted) throw comicWords.slow('PDF');
		// What pdf.js says of a file it can't read is for no reader.
		throw e instanceof ComicError ? e : comicWords.broken('PDF');
	} finally {
		clearTimeout(timer);
	}
}

/**
 * An encrypted PDF's facts. No stream of it can be taken as it is, so every
 * page is to be drawn: in a tab and on THIS PHONE `measure` (pdf.js) gives
 * the pages' sizes, or says it is locked. A computer can draw none of it, and
 * refuses it as locked when it asks a password, else as encrypted, with words
 * that claim none.
 */
async function encrypted(
	pdf: PdfFile,
	path: string,
	measure: Measure | null
): Promise<PageFacts[]> {
	if (measure) {
		// Nothing of the file is read past its trailer's /Encrypt, and the turn
		// may wait behind a long unpack: its handle is not held for that.
		await pdf.close();
		// pdf.js measures in cache.ts' turn, with every draw and every unpack:
		// pdf-draw.ts holds one document, and `documentOf` lets go of whatever is
		// open, so a measure beside a draw aborted whichever was still loading.
		// Its time runs from when its turn starts, as a drawn page's does, so a
		// wait behind an unpack is never refused as too large. No turn job
		// reaches this, so it can't wait on itself: `inTurn`'s jobs are
		// `unpacked`'s unpack (libarchive.ts' decoder, rar.ts' bsdtar) and
		// `cachedPage`'s make (`pdfPage`'s draw alone), and `pdfFacts` is called
		// only by comic.ts' `pdfPages`, outside any turn.
		const sizes = await inTurn(() => inTime(LIMITS.ms, (signal) => measure(path, signal)));
		if (sizes.length > LIMITS.pages) throw comicWords.large('PDF');
		return sizes.map(({ w, h }) => ({ w, h, picture: null, why: 'encrypted' }));
	}
	// Written out where the import is, so the web edition's build drops it.
	const check =
		typeof __WEB_EDITION__ !== 'undefined' && __WEB_EDITION__
			? null
			: await import('./pdf-password.ts');
	const opens = check ? check.opensWithoutPassword(await pdf.encryption()) : null;
	throw opens === false ? comicWords.locked('PDF') : comicWords.encrypted('PDF');
}

/**
 * Every page's facts, by the rule; a PDF that can't be read that far is
 * refused with its word. An encrypted one is `encrypted`'s, by `measure`
 * where there is one.
 */
export async function pdfFacts(path: string, measure: Measure | null = null): Promise<PageFacts[]> {
	const deadline = Date.now() + Math.max(0, LIMITS.ms);
	const pdf = await openPdf(path, deadline);
	try {
		if (pdf.trailer.has('Encrypt')) return await encrypted(pdf, path, measure);
		const pages = await pdf.pages();
		if (pages.length > LIMITS.pages) throw comicWords.large('PDF');
		const out: PageFacts[] = [];
		for (const p of pages) {
			pdf.late();
			out.push(await pictureOf(pdf, p));
		}
		return out;
	} catch (e) {
		throw refusal(e);
	} finally {
		await pdf.close();
	}
}

async function openPdf(path: string, deadline: number): Promise<PdfFile> {
	if ((await stat(path)).size > LIMITS.bytes) throw comicWords.large('PDF');
	try {
		return await PdfFile.open(path, deadline);
	} catch (e) {
		throw refusal(e);
	}
}

/** Damage, as the reader is told it; a refusal already worded stays as it is. */
function refusal(e: unknown): unknown {
	if (e instanceof Late) return comicWords.slow('PDF');
	if (e instanceof Damaged || e instanceof Unsupported) return comicWords.broken('PDF');
	return e;
}

/** A page's size as the reader is served it: its picture's pixels, or the size it is drawn at. */
export const servedSize = (f: PageFacts): { w: number; h: number } =>
	f.picture ? { w: f.picture.width, h: f.picture.height } : drawSize(f.w, f.h);

/**
 * Page `index` of the PDF at `path`, as the reader is served it, from its
 * `facts` (`pdfFacts`). A page the rule takes is its JPEG, read from the
 * file each time it is asked for and never copied. A page it refuses is drawn
 * by `draw` the first time it is asked for, kept in the comic cache, and
 * served from there after; with no `draw` (a computer) it is refused. A page
 * that draws for longer than `LIMITS.ms` is stopped and refused.
 */
export async function pdfPage(
	path: string,
	index: number,
	facts: PageFacts[],
	draw: Draw | null
): Promise<{ bytes: Uint8Array; type: string }> {
	const f = facts[index];
	if (!f) throw new RangeError(`no page ${index}`);
	if (f.picture) {
		const fh = await open(path, 'r');
		try {
			const bytes = Buffer.alloc(f.picture.length);
			const { bytesRead } = await fh.read(bytes, 0, f.picture.length, f.picture.start);
			if (bytesRead < f.picture.length) throw comicWords.broken('PDF');
			return { bytes, type: 'image/jpeg' };
		} finally {
			await fh.close();
		}
	}
	if (!draw) throw comicWords.drawn('PDF');
	// The turn is given back when the time is up, whether the drawing heeds the signal or not.
	const file = await cachedPage(path, index, async () => {
		const got = await inTime(LIMITS.ms, (signal) => draw(path, index, drawSize(f.w, f.h), signal));
		return { bytes: got.bytes, ext: EXT[got.type] ?? 'png' };
	});
	return { bytes: await readFile(file), type: TYPE[file.slice(file.lastIndexOf('.') + 1)] };
}
