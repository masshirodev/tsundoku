import { LIMITS, type Limits } from './limits.ts';
import { damaged, tooLarge } from './refusal.ts';

/**
 * What the blocks hold (doc/LIBRARY-FILE.md, "The inside"): pieces, each five
 * bytes (its kind, its length) and its bytes. A piece of text is at most
 * 1 MiB of records, one JSON object a line, deflated on its own; a piece of a
 * picture is its bytes as they are, since WebP and MKV don't shrink. A line
 * may run on into the next piece of text, never across a picture's.
 */

const TEXT = 1;
const PICTURE = 2;
const HEAD = 5;

const enc = new TextEncoder();

/** What the writer gives, and the reader gets back: a record's line, or some of a picture's bytes. */
export type Item = { line: string } | { bytes: Uint8Array };

function piece(kind: number, bytes: Uint8Array): Uint8Array {
	const out = new Uint8Array(HEAD + bytes.length);
	out[0] = kind;
	new DataView(out.buffer).setUint32(1, bytes.length);
	out.set(bytes, HEAD);
	return out;
}

/**
 * How much of a piece the decompressor is given at a time. A browser inflates
 * a whole chunk before its first answer can be read, so given the piece as one,
 * 1 MiB of it would be a gigabyte in memory before any limit is asked. In
 * slices, it waits for what it made to be read before it takes the next.
 */
export const SLICE_BYTES = 16 * 1024;

/**
 * Bytes through a (de)compressor, `slice` at a time, stopped past `limit`
 * (null). What is made past the limit is at most one slice's worth: deflate
 * grows at most about 1,032 times, so 16 KiB make about 16 MiB.
 */
async function through(
	bytes: Uint8Array,
	by: CompressionStream | DecompressionStream,
	limit: number,
	slice: number
): Promise<Uint8Array | null> {
	let from = 0;
	const source = new ReadableStream<BufferSource>(
		{
			pull(c) {
				if (from < bytes.length)
					c.enqueue(bytes.subarray(from, (from += slice)) as Uint8Array<ArrayBuffer>);
				if (from >= bytes.length) c.close();
			}
		},
		{ highWaterMark: 0 }
	);
	const reader = source.pipeThrough(by).getReader();
	const parts: Uint8Array[] = [];
	let total = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		total += value.length;
		if (total > limit) {
			await reader.cancel().catch(() => {});
			return null;
		}
		parts.push(value);
	}
	const out = new Uint8Array(total);
	let at = 0;
	for (const p of parts) {
		out.set(p, at);
		at += p.length;
	}
	return out;
}

const deflated = async (text: Uint8Array) =>
	piece(TEXT, (await through(text, new CompressionStream('deflate-raw'), Infinity, text.length))!);

/** The writer's half: lines gathered into pieces, pictures passed on as they come. */
export async function* pack(
	items: AsyncIterable<Item>,
	limits: Limits = LIMITS
): AsyncGenerator<Uint8Array> {
	const text = new Uint8Array(limits.pieceBytes);
	let held = 0;
	for await (const item of items) {
		if ('bytes' in item) {
			if (held > 0) yield await deflated(text.subarray(0, held));
			held = 0;
			for (let at = 0; at < item.bytes.length; at += limits.pieceBytes)
				yield piece(PICTURE, item.bytes.subarray(at, at + limits.pieceBytes));
			continue;
		}
		const line = enc.encode(`${item.line}\n`);
		for (let at = 0; at < line.length;) {
			const take = Math.min(text.length - held, line.length - at);
			text.set(line.subarray(at, at + take), held);
			held += take;
			at += take;
			if (held === text.length) {
				yield await deflated(text);
				held = 0;
			}
		}
	}
	if (held > 0) yield await deflated(text.subarray(0, held));
}

/** Takes bytes in any sizes and gives them back in the sizes asked for. */
function taker(blocks: AsyncIterator<Uint8Array>) {
	let block = new Uint8Array(0);
	let at = 0;
	return async (length: number): Promise<Uint8Array | null> => {
		const out = new Uint8Array(length);
		let got = 0;
		while (got < length) {
			if (at === block.length) {
				const next = await blocks.next();
				if (next.done) {
					if (got === 0) return null;
					throw damaged('a piece that stops short');
				}
				block = next.value as Uint8Array<ArrayBuffer>;
				at = 0;
				continue;
			}
			const take = Math.min(length - got, block.length - at);
			out.set(block.subarray(at, at + take), got);
			got += take;
			at += take;
		}
		return out;
	};
}

/** The reader's half. Every length is checked before anything that long is kept. */
export async function* unpack(
	blocks: AsyncIterable<Uint8Array>,
	limits: Limits = LIMITS
): AsyncGenerator<Item> {
	const iterator = blocks[Symbol.asyncIterator]();
	const take = taker(iterator);
	// A piece that doesn't shrink grows by a few bytes a block.
	const storedMost = limits.pieceBytes + Math.ceil(limits.pieceBytes / 1000) + 64;
	const dec = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
	let rest = '';
	let total = 0;
	try {
		for (;;) {
			const head = await take(HEAD);
			if (!head) break;
			const length = new DataView(head.buffer).getUint32(1);
			const kind = head[0];
			if (kind !== TEXT && kind !== PICTURE) throw damaged('a piece of no known kind');
			if (length > (kind === TEXT ? storedMost : limits.pieceBytes))
				throw tooLarge('piece', limits.pieceBytes);
			const bytes = length === 0 ? new Uint8Array(0) : await take(length);
			if (!bytes) throw damaged('a piece that stops short');
			if (kind === PICTURE) {
				if (rest !== '') throw damaged('a record that stops at a picture');
				yield { bytes };
				continue;
			}
			let text: Uint8Array | null;
			try {
				text = await through(
					bytes,
					new DecompressionStream('deflate-raw'),
					limits.pieceBytes,
					SLICE_BYTES
				);
			} catch {
				throw damaged('a piece that doesn’t unpack');
			}
			if (!text) throw tooLarge('piece', limits.pieceBytes);
			total += text.length;
			if (total > limits.textBytes) throw tooLarge('text', limits.textBytes);
			let chars: string;
			try {
				chars = dec.decode(text, { stream: true });
			} catch {
				throw damaged('text that isn’t UTF-8');
			}
			let from = 0;
			for (let nl; (nl = chars.indexOf('\n', from)) >= 0; from = nl + 1) {
				const line = rest + chars.slice(from, nl);
				rest = '';
				if (line.length > limits.line) throw tooLarge('line', limits.line);
				yield { line };
			}
			rest += chars.slice(from);
			if (rest.length > limits.line) throw tooLarge('line', limits.line);
		}
		try {
			dec.decode();
		} catch {
			throw damaged('text that isn’t UTF-8');
		}
		if (rest !== '') throw damaged('a record that stops short');
	} finally {
		await iterator.return?.(undefined);
	}
}
