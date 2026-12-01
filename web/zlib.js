// The web edition's `node:zlib` (doc/WEB-EDITION.md, "Files"): `inflateRaw`,
// which src/lib/server/zip.ts calls to read a deflated member of a CBZ or an
// EPUB, on the browser's own DecompressionStream. Every other zlib name stays
// a stub that throws, naming the call (web/node-stubs.js, IMPLEMENTED).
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
 * Inflates raw deflate data, to at most `maxOutputLength` bytes.
 * @param {Uint8Array} data
 * @param {{ maxOutputLength?: number }} [options]
 * @returns {Promise<Buffer>}
 */
export async function inflateRawBounded(data, options = {}) {
	const max = options.maxOutputLength ?? UNBOUNDED;
	const stream = new Blob([/** @type {Uint8Array<ArrayBuffer>} */ (data)])
		.stream()
		.pipeThrough(new DecompressionStream('deflate-raw'));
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
 * Node's callback form: `inflateRaw(data, [options], callback)`.
 * @param {Uint8Array} data
 * @param {{ maxOutputLength?: number } | ((e: Error | null, out?: Buffer) => void)} options
 * @param {(e: Error | null, out?: Buffer) => void} [callback]
 */
export function inflateRaw(data, options, callback) {
	const cb = typeof options === 'function' ? options : callback;
	const opts = typeof options === 'function' ? {} : (options ?? {});
	if (typeof cb !== 'function')
		throw new TypeError('The "callback" argument must be of type function');
	inflateRawBounded(data, opts).then(
		(out) => cb(null, out),
		(e) => cb(e instanceof Error ? e : new Error(String(e)))
	);
}
