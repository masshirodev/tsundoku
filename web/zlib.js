// The web edition's `node:zlib` (doc/WEB-EDITION.md, "The stand-ins"), on the
// browser's own DecompressionStream: `inflateRaw`, which src/lib/server/zip.ts
// calls to read a deflated member of a CBZ or an EPUB, and `gunzip`, which the
// import calls to read a Mihon backup (src/lib/server/import/mihon.ts). Every
// other zlib name stays a stub that throws, naming the call
// (web/node-stubs.js, IMPLEMENTED).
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
