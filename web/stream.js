// The web edition's `node:stream` (doc/WEB-EDITION.md, "Files"): only
// `Readable.toWeb`, which a page's route calls on what `createReadStream`
// gave it (src/routes/api/entries/[id]/pages/[n]/+server.ts). In the web
// edition `createReadStream` already makes a web ReadableStream (web/fs.js),
// so `toWeb` hands it back. Everything else about `Readable`, and every other
// name of the module, still throws, naming the call (web/node-stubs.js).

/** @param {string} what @returns {(...args: unknown[]) => never} */
const missing = (what) => () => {
	throw new Error(`node:stream.${what} is not in the web edition`);
};

/**
 * A function, as Node's `Readable` is, so a class that extends it still loads;
 * making one throws, naming the call.
 */
export const Readable = Object.assign(
	function Readable() {
		missing('Readable')();
	},
	{
		/** @param {unknown} stream */
		toWeb(stream) {
			if (stream instanceof ReadableStream) return stream;
			throw new Error(
				'node:stream.Readable.toWeb is given a web ReadableStream in the web edition'
			);
		},
		from: missing('Readable.from'),
		fromWeb: missing('Readable.fromWeb')
	}
);
