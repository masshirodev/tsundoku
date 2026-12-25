import jbig2 from 'pdfjs-dist/wasm/jbig2.wasm?url&inline';
import openjpeg from 'pdfjs-dist/wasm/openjpeg.wasm?url&inline';

/**
 * pdf.js' picture decoders, in a tab and on THIS PHONE (pdf-draw.ts):
 * `openjpeg.wasm` for JPEG 2000, `jbig2.wasm` for JBIG2 and CCITT fax, which
 * pdf.js decodes nowhere else. Each is carried as a `data:` URL (`&inline`,
 * as libarchive-web.ts carries the archive decoder) in this module's own
 * chunk of the server worker, loaded only when a page holds such a picture,
 * so it is there offline with nothing to fetch.
 */
const FILES: Record<string, string> = { 'jbig2.wasm': jbig2, 'openjpeg.wasm': openjpeg };

/** The decoder pdf.js asks for by `name`, or null for one not carried. */
export async function wasmFile(name: string): Promise<Uint8Array | null> {
	const url = FILES[name];
	if (!url) return null;
	if (url.startsWith('data:')) return Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
	return new Uint8Array(await (await fetch(url)).arrayBuffer());
}
