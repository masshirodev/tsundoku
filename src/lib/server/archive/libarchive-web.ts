import url from 'libarchive-wasm/dist/libarchive.wasm?url';

/**
 * The decoder's WebAssembly in a tab and on THIS PHONE (libarchive.ts): the
 * server worker's library build carries it as a `data:` URL inside its own
 * code, so it is there offline with nothing to fetch. Read by the web edition
 * alone; a computer's server reads the package's own file.
 */
export async function wasmBytes(): Promise<Uint8Array> {
	if (url.startsWith('data:')) return Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
	return new Uint8Array(await (await fetch(url)).arrayBuffer());
}
