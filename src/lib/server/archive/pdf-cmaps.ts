/**
 * pdf.js' cMaps, in a tab and on THIS PHONE (pdf-draw.ts' `Carried`): the
 * 168 `.bcmap` files pdfjs-dist ships, which read the codes of a font whose
 * encoding is a predefined CMap other than Identity (`UniJIS-UCS2-H`,
 * `GBK-EUC-H`, …), mostly Chinese, Japanese and Korean text. pdf.js builds
 * Identity-H and Identity-V itself and asks for every other one by name,
 * and a cMap it can't have fails its font, whose text is then not drawn.
 *
 * Each is carried as a `data:` URL (`&inline`, as pdf-wasm.ts carries the
 * picture decoders) in a chunk of its own, loaded only when a page names
 * it, so it is there offline with nothing to fetch and costs nothing until
 * then. A cMap that uses another (`usecmap`) is asked for again by pdf.js,
 * through the same door. The glob is the package's own folder, so a
 * pdfjs-dist that adds or drops one carries what it ships.
 */
const CMAPS = import.meta.glob<string>('/node_modules/pdfjs-dist/cmaps/*.bcmap', {
	query: '?url&inline',
	import: 'default'
});
const FOLDER = '/node_modules/pdfjs-dist/cmaps/';

/** The names carried, `78-EUC-H.bcmap` and the rest. */
export const cMapNames = (): string[] => Object.keys(CMAPS).map((k) => k.slice(FOLDER.length));

/** The cMap pdf.js asks for by `name` (`UniJIS-UCS2-H.bcmap`), or null for one not carried. */
export async function cMapFile(name: string): Promise<Uint8Array | null> {
	const load = CMAPS[`${FOLDER}${name}`];
	if (!load) return null;
	const url = await load();
	if (url.startsWith('data:')) return Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
	return new Uint8Array(await (await fetch(url)).arrayBuffer());
}
