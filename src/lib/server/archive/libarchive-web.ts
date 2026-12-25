import url from 'libarchive-wasm/dist/libarchive.wasm?url&inline';

/**
 * The decoder's WebAssembly in a tab and on THIS PHONE (libarchive.ts),
 * carried as a `data:` URL inside the server worker's own code (`&inline`;
 * a plain `?url` is a file under `/_app/immutable/assets/` that the service
 * worker doesn't keep, so offline it is not there), in this module's chunk,
 * loaded only when an archive is unpacked. Read by the web edition alone; a
 * computer's server reads the package's own file.
 */
export async function wasmBytes(): Promise<Uint8Array> {
	if (url.startsWith('data:')) return Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
	return new Uint8Array(await (await fetch(url)).arrayBuffer());
}
