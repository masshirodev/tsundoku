// eslint-disable-next-line @typescript-eslint/triple-slash-reference -- the package types no worker module, and site/ and fetcher/ compile this file without src/ ambient types
/// <reference path="./pdfjs-worker.d.ts" />
import { readFile } from 'node:fs/promises';
import {
	getDocument,
	type PDFDocumentLoadingTask,
	type PDFDocumentProxy,
	type PDFPageProxy
} from 'pdfjs-dist';
import * as pdfWorker from 'pdfjs-dist/build/pdf.worker.mjs';
import { LIMITS } from './cache.ts';
import { comicWords } from './words.ts';

/**
 * A PDF page drawn, in a tab and on THIS PHONE (doc/IMPORT-FORMATS.md, "A
 * PDF"): what pdf.ts' picture rule refuses. Loaded by the web edition alone,
 * behind `__WEB_EDITION__` (comic.ts), so a computer's server never imports
 * pdfjs-dist, whose optional native canvas the release would otherwise carry
 * for every platform.
 *
 * pdf.js runs here on the server worker's own thread:
 *
 * - its worker half is handed to it as a module (`globalThis.pdfjsWorker`),
 *   so it starts no Worker of its own, whose `.mjs` THIS PHONE would serve as
 *   `application/octet-stream`;
 * - no eval (`isEvalSupported: false`): the page's policy has no
 *   `'unsafe-eval'`;
 * - glyphs drawn as paths (`disableFontFace`): a worker has no document to
 *   add a font to;
 * - nothing fetched: the WebAssembly picture decoders (JPEG 2000, JBIG2,
 *   CCITT) come from the build itself (pdf-wasm.ts, `Carried`); no cMaps,
 *   standard fonts or colour profiles are shipped, so a page still draws its
 *   pictures and the text its file embeds, and an ICC colour is drawn in the
 *   space it names as its alternate;
 * - an `OffscreenCanvas` for every canvas it asks for, since there is no
 *   document, and no SVG filters, which need one.
 */

(globalThis as { pdfjsWorker?: unknown }).pdfjsWorker ??= pdfWorker;

class OffscreenCanvasFactory {
	create(width: number, height: number) {
		if (width <= 0 || height <= 0) throw new Error('Invalid canvas size');
		const canvas = new OffscreenCanvas(width, height);
		return { canvas, context: canvas.getContext('2d', { willReadFrequently: true }) };
	}
	reset(c: { canvas: OffscreenCanvas }, width: number, height: number) {
		c.canvas.width = width;
		c.canvas.height = height;
	}
	destroy(c: { canvas: OffscreenCanvas | null; context: unknown }) {
		if (c.canvas) c.canvas.width = c.canvas.height = 0;
		c.canvas = null;
		c.context = null;
	}
	getNoAlphaContext(canvas: OffscreenCanvas) {
		return canvas.getContext('2d', { alpha: false, willReadFrequently: true });
	}
}

/** pdf.js' filter factory with every filter off: they are SVG, and a worker has no document. */
class NoFilters {
	addFilter() {
		return 'none';
	}
	addHCMFilter() {
		return 'none';
	}
	addAlphaFilter() {
		return 'none';
	}
	addLuminosityFilter() {
		return 'none';
	}
	addKnockoutFilter() {
		return 'none';
	}
	addHighlightHCMFilter() {
		return 'none';
	}
	addSelectionHCMFilter() {
		return 'none';
	}
	addSelectionFilter() {
		return 'none';
	}
	createSelectionStyle() {
		return null;
	}
	destroy() {}
}

/**
 * What pdf.js would fetch by URL, answered from the build: its picture
 * decoders, and nothing else, so a cMap or a standard font asked for is
 * missing as it would be offline, which pdf.js draws past.
 */
class Carried {
	async fetch({ kind, filename }: { kind: string; filename: string }): Promise<Uint8Array> {
		const bytes =
			kind === 'wasmUrl' ? await (await import('./pdf-wasm.ts')).wasmFile(filename) : null;
		if (!bytes) throw new Error(`${filename} is not carried`);
		return bytes;
	}
}

/**
 * The document last opened, kept while its pages are drawn one after another
 * (a reader turning pages), and let go a minute after its last job ends:
 * pdf.js holds the whole file in memory.
 */
const IDLE_MS = 60_000;
let idle: ReturnType<typeof setTimeout> | undefined;
/**
 * A document opened, with the jobs (`draw`, `measure`) under way in it. Each
 * opening is its own slot, so a timer armed for one never lets go of another
 * opened later for the same path.
 */
type Slot = {
	path: string;
	doc: Promise<PDFDocumentProxy>;
	task: Promise<PDFDocumentLoadingTask>;
	jobs: number;
};
let open: Slot | null = null;

/**
 * The document at `path`, held for one more job until `release`, letting go
 * of whatever other one is open, loaded or not: a loading task let go that
 * way fails with 'Loading aborted'. So every caller (`draw`, `measure`) runs
 * in cache.ts' turn, one at a time (pdf.ts' `pdfPage` and `encrypted`). The
 * turn is given back when a job's time is up, not when pdf.js stops, so a
 * late job can still be in the document when the next one starts:
 * - on the same path, they share it, and its minute runs from the last of
 *   them to end, never under the other;
 * - on another, the next lets it go under the late one, whose `readFile`,
 *   `getDocument` or page can't be stopped, which is harmless only because
 *   the late job has already been refused.
 */
function documentOf(path: string): Slot {
	if (open?.path === path) {
		open.jobs++;
		return open;
	}
	if (open) void letGo(open.task);
	const task = readFile(path).then((data) =>
		getDocument({
			data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
			isEvalSupported: false,
			disableFontFace: true,
			useSystemFonts: false,
			disableWorkerRendering: true,
			stopAtErrors: false,
			CanvasFactory: OffscreenCanvasFactory,
			FilterFactory: NoFilters,
			BinaryDataFactory: Carried,
			useWorkerFetch: false,
			verbosity: 0
		} as Parameters<typeof getDocument>[0])
	);
	const doc = task.then((t) => t.promise);
	const slot: Slot = { path, doc, task, jobs: 1 };
	open = slot;
	doc.catch(() => {
		if (open === slot) open = null;
	});
	return slot;
}

/**
 * A job's end in `slot`. If its document is still the one held, its minute
 * starts again from here: the countdown before it is cleared, so there is
 * only ever one, and it runs from the latest job to end. A job that ends in a
 * document already let go leaves alone the countdown of the one held now.
 */
function release(slot: Slot): void {
	slot.jobs--;
	if (open !== slot) return;
	clearTimeout(idle);
	idle = setTimeout(() => void done(slot), IDLE_MS);
}

/**
 * Page `index` (0-based) drawn at `size`, encoded as the canvas can: WebP is
 * asked, and the type the blob has is the type the page is kept under, since
 * a canvas that can't encode WebP hands back PNG.
 */
export async function draw(
	path: string,
	index: number,
	size: { w: number; h: number },
	signal: AbortSignal
): Promise<{ bytes: Uint8Array; type: string }> {
	const slot = documentOf(path);
	try {
		return await drawn(await (await slot.doc).getPage(index + 1), size, signal);
	} finally {
		release(slot);
	}
}

async function drawn(
	page: PDFPageProxy,
	size: { w: number; h: number },
	signal: AbortSignal
): Promise<{ bytes: Uint8Array; type: string }> {
	let task: ReturnType<typeof page.render> | null = null;
	const cancel = () => task?.cancel();
	signal.addEventListener('abort', cancel, { once: true });
	try {
		const unit = page.getViewport({ scale: 1 });
		const viewport = page.getViewport({ scale: size.w / unit.width });
		const canvas = new OffscreenCanvas(size.w, size.h);
		const context = canvas.getContext('2d', { alpha: false })!;
		context.fillStyle = '#fff';
		context.fillRect(0, 0, size.w, size.h);
		task = page.render({
			canvas: canvas as unknown as HTMLCanvasElement,
			canvasContext: context as unknown as CanvasRenderingContext2D,
			viewport
		});
		if (signal.aborted) task.cancel();
		await task.promise;
		const blob = await canvas.convertToBlob({ type: 'image/webp', quality: 0.9 });
		return { bytes: new Uint8Array(await blob.arrayBuffer()), type: blob.type };
	} finally {
		signal.removeEventListener('abort', cancel);
		page.cleanup();
	}
}

/**
 * Each page's size in points, turned as `/Rotate` turns it, of a PDF pdf.ts
 * can't read: an encrypted one, which pdf.js decrypts when it asks no
 * password. One that asks a password is locked (pdf.js' `PasswordException`;
 * none is asked here). The document is kept for the pages drawn after.
 */
export async function measure(
	path: string,
	signal: AbortSignal
): Promise<{ w: number; h: number }[]> {
	const slot = documentOf(path);
	try {
		const doc = await slot.doc;
		if (doc.numPages > LIMITS.pages) throw comicWords.large('PDF');
		const out: { w: number; h: number }[] = [];
		for (let i = 1; i <= doc.numPages && !signal.aborted; i++) {
			const page = await doc.getPage(i);
			const { width, height } = page.getViewport({ scale: 1 });
			out.push({ w: width, h: height });
			page.cleanup();
		}
		return out;
	} catch (e) {
		if ((e as { name?: unknown } | null)?.name === 'PasswordException')
			throw comicWords.locked('PDF');
		throw e;
	} finally {
		release(slot);
	}
}

/**
 * Lets the document of `slot` go, if it is still the one held and no job is
 * in it: a job that began since the countdown started (it is not stopped
 * then) ends in `release`, which starts it again.
 */
async function done(slot: Slot): Promise<void> {
	if (open !== slot || slot.jobs > 0) return;
	open = null;
	await letGo(slot.task);
}

const letGo = (task: Promise<PDFDocumentLoadingTask>) =>
	task.then((t) => t.destroy()).catch(() => {});
