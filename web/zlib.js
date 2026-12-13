// The web edition's `node:zlib` (doc/WEB-EDITION.md, "The stand-ins"), on the
// browser's own DecompressionStream: `inflateRaw`, which src/lib/server/zip.ts
// calls to read a deflated member of a CBZ or an EPUB, and `gunzip`, which the
// import calls to read a Mihon backup (src/lib/server/import/mihon.ts); and, to
// write a zip (src/lib/server/zip-write.ts: a novel's chapter read online is
// made a book in memory), `crc32` and `deflateRawSync`, and `gzipSync` for the
// downloader's own backup (src/lib/server/engine/worker.ts). Every other zlib name
// stays a stub that throws, naming the call (web/node-stubs.js, IMPLEMENTED).
//
// The bound is the point (zip.ts' header): an archive's directory can claim
// any size, and a few kilobytes can inflate to gigabytes. Node stops at
// `maxOutputLength` with ERR_BUFFER_TOO_LARGE; so does this, cancelling the
// stream as soon as the output passes it, before any more is inflated.
import { Buffer } from 'buffer';

/** Node's default bound when none is given (buffer.constants.MAX_LENGTH on 64-bit). */
const UNBOUNDED = 2 ** 53 - 1;

/**
 * @param {number} max
 */
function tooLarge(max) {
	return Object.assign(new RangeError(`Cannot create a Buffer larger than ${max} bytes`), {
		code: 'ERR_BUFFER_TOO_LARGE'
	});
}

/**
 * @typedef {{ maxOutputLength?: number }} Options
 * @typedef {(e: Error | null, out?: Buffer) => void} Callback
 */

/**
 * Decompresses [data], to at most `maxOutputLength` bytes.
 * @param {CompressionFormat} format
 * @param {Uint8Array} data
 * @param {Options} options
 * @returns {Promise<Buffer>}
 */
async function bounded(format, data, options) {
	const max = options.maxOutputLength ?? UNBOUNDED;
	const stream = new Blob([/** @type {Uint8Array<ArrayBuffer>} */ (data)])
		.stream()
		.pipeThrough(new DecompressionStream(format));
	const reader = stream.getReader();
	/** @type {Uint8Array[]} */
	const parts = [];
	let total = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		total += value.length;
		if (total > max) {
			await reader.cancel().catch(() => {});
			throw tooLarge(max);
		}
		parts.push(value);
	}
	return Buffer.concat(parts, total);
}

/**
 * Node's callback form: `call(data, [options], callback)`.
 * @param {CompressionFormat} format
 * @returns {(data: Uint8Array, options: Options | Callback, callback?: Callback) => void}
 */
const calledBack = (format) => (data, options, callback) => {
	const cb = typeof options === 'function' ? options : callback;
	const opts = typeof options === 'function' ? {} : (options ?? {});
	if (typeof cb !== 'function')
		throw new TypeError('The "callback" argument must be of type function');
	bounded(format, data, opts).then(
		(out) => cb(null, out),
		(e) => cb(e instanceof Error ? e : new Error(String(e)))
	);
};

/**
 * Raw deflate, as a zip's member is: `inflateRaw(data, [options], callback)`.
 * @param {Uint8Array} data
 * @param {Options | Callback} options
 * @param {Callback} [callback]
 */
export function inflateRaw(data, options, callback) {
	calledBack('deflate-raw')(data, options, callback);
}

/**
 * One gzip file: `gunzip(data, [options], callback)`. Bytes after the file's
 * end are an error here, where Node skips zeros and reads a second file on.
 * @param {Uint8Array} data
 * @param {Options | Callback} options
 * @param {Callback} [callback]
 */
export function gunzip(data, options, callback) {
	calledBack('gzip')(data, options, callback);
}

/** CRC-32's table, the polynomial zlib's and zip's. */
const CRC = Uint32Array.from({ length: 256 }, (_, n) => {
	for (let k = 0; k < 8; k++) n = n & 1 ? (n >>> 1) ^ 0xedb88320 : n >>> 1;
	return n;
});

/** @param {Uint8Array | string} data */
const bytesOf = (data) => (typeof data === 'string' ? Buffer.from(data) : data);

/**
 * `crc32(data, [value])`, carried on from [value].
 * @param {Uint8Array | string} data
 * @param {number} [value]
 */
export function crc32(data, value = 0) {
	let c = ~value;
	for (const b of bytesOf(data)) c = (c >>> 8) ^ CRC[(c ^ b) & 0xff];
	return ~c >>> 0;
}

/** The most one stored block holds: its length is two bytes. */
const STORED = 0xffff;

/**
 * Raw deflate that packs nothing: the format's stored blocks, the data as it
 * is behind five bytes each. A browser deflates asynchronously only, and the
 * one caller is synchronous and keeps what it makes in memory for minutes, so
 * a right answer matters here and a small one does not.
 * @param {Uint8Array | string} data
 */
export function deflateRawSync(data) {
	const bytes = bytesOf(data);
	const blocks = Math.max(1, Math.ceil(bytes.length / STORED));
	const out = Buffer.alloc(bytes.length + blocks * 5);
	for (let i = 0, at = 0; i < blocks; i++) {
		const part = bytes.subarray(i * STORED, (i + 1) * STORED);
		out[at] = i === blocks - 1 ? 1 : 0;
		out.writeUInt16LE(part.length, at + 1);
		out.writeUInt16LE(~part.length & 0xffff, at + 3);
		out.set(part, at + 5);
		at += 5 + part.length;
	}
	return out;
}

/**
 * One gzip file around `deflateRawSync`'s stored blocks, so as large as what
 * it holds: header, data, CRC-32, length (RFC 1952). No name and no time, as
 * Node writes none.
 * @param {Uint8Array | string} data
 */
export function gzipSync(data) {
	const bytes = bytesOf(data);
	const end = Buffer.alloc(8);
	end.writeUInt32LE(crc32(bytes), 0);
	end.writeUInt32LE(bytes.length >>> 0, 4);
	// Deflate, no flags, no time, no extra flags, system unknown.
	return Buffer.concat([
		Buffer.from([0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 0xff]),
		deflateRawSync(bytes),
		end
	]);
}
