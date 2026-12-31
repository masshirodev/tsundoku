// eslint-disable-next-line @typescript-eslint/triple-slash-reference -- the package types no worker module, and site/ and fetcher/ compile this file without src/ ambient types
/// <reference path="./pdfjs-worker.d.ts" />
import { open as openFile, type FileHandle } from 'node:fs/promises';
import {
	getDocument,
	PDFDataRangeTransport,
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
 * - the file is read by range from its handle, as pdf.js asks for what it
 *   needs (`FileRanges`), never whole into memory: a large PDF is not held
 *   for a page;
 * - its worker half is handed to it as a module (`globalThis.pdfjsWorker`),
 *   so it starts no Worker of its own, whose `.mjs` THIS PHONE would serve as
 *   `application/octet-stream`;
 * - no eval (`isEvalSupported: false`): the page's policy has no
 *   `'unsafe-eval'`;
 * - glyphs drawn as paths (`disableFontFace`): a worker has no document to
 *   add a font to;
 * - nothing fetched: the WebAssembly picture decoders (JPEG 2000, JBIG2,
 *   CCITT) and the cMaps come from the build itself (pdf-wasm.ts,
 *   pdf-cmaps.ts, `Carried`), so a page draws its pictures and the text in
 *   the fonts its file embeds, whatever CMap their encoding names; no
 *   standard fonts or colour profiles are shipped, so text in a font the
 *   file doesn't embed is not drawn (nor would a CJK one be with them: pdf.js'
 *   standard fonts are Latin), and an ICC colour is drawn in the space it names as its
 *   alternate;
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
 * decoders (pdf-wasm.ts) and its cMaps (pdf-cmaps.ts), and nothing else, so
 * a standard font asked for is missing as it would be offline, which pdf.js
 * draws past.
 */
class Carried {
	async fetch({ kind, filename }: { kind: string; filename: string }): Promise<Uint8Array> {
		const bytes =
			kind === 'wasmUrl'
				? await (await import('./pdf-wasm.ts')).wasmFile(filename)
				: kind === 'cMapUrl'
					? await (await import('./pdf-cmaps.ts')).cMapFile(filename)
					: null;
		if (!bytes) throw new Error(`${filename} is not carried`);
		return bytes;
	}
}

/**
 * A file as pdf.js reads it: by range, from its handle, as it asks. With
 * `disableAutoFetch` it asks only for what a page needs (the trailer, the
 * cross-references, the objects drawn), so a page of a large PDF holds that
 * and not the file: reading the file whole held it once, and about twice
 * while it was read (doc/IMPORT-FORMATS.md, "A PDF"). A range is read in
 * full or not at all. pdf.js has no word for a range that fails and would
 * wait on it for good, so a failed read rejects `failed` instead, which every
 * job in the document races.
 */
class FileRanges extends PDFDataRangeTransport {
	readonly failed: Promise<never>;
	#fail: (e: unknown) => void = () => {};
	constructor(
		private readonly fh: FileHandle,
		length: number
	) {
		super(length, new Uint8Array(0));
		this.failed = new Promise<never>((_, reject) => (this.#fail = reject));
		// Nobody may be racing it when it fails (a document let go under a late
		// read): the jobs that are see it all the same.
		this.failed.catch(() => {});
	}
	override requestDataRange(begin: number, end: number): void {
		void this.#read(begin, end)
			.then((bytes) => this.onDataRange(begin, bytes))
			.catch(() => this.#fail(comicWords.unreadable('PDF')));
	}
	async #read(begin: number, end: number): Promise<Uint8Array> {
		const bytes = new Uint8Array(end - begin);
		for (let got = 0; got < bytes.length;) {
			const { bytesRead } = await this.fh.read(bytes, got, bytes.length - got, begin + got);
			// Shorter than it was measured: the file changed since it was opened.
			if (bytesRead === 0) throw new Error('the file ended early');
			got += bytesRead;
		}
		return bytes;
	}
}

/**
 * pdf.js' own: it merges the chunks a read needs that lie side by side into
 * one request, so a small chunk costs no more reads, and what is read past
 * what was asked is at most one chunk at each end.
 */
const RANGE_CHUNK = 65_536;

/**
 * The document last opened, kept while its pages are drawn one after another
 * (a reader turning pages), and let go a minute after its last job ends:
 * pdf.js keeps every range of the file it has read, and the file's handle is
 * open while it is held.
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
	handle: Promise<FileHandle>;
	doc: Promise<PDFDocumentProxy>;
	task: Promise<PDFDocumentLoadingTask>;
	/** A read of the file that failed: the slot is let go, and its jobs refused. */
	failed: Promise<never>;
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
 * - on another, the next lets it go under the late one, whose range reads
 *   (`FileRanges`), `getDocument` or page can't be stopped, which is
 *   harmless only because the late job has already been refused.
 */
function documentOf(path: string): Slot {
	if (open?.path === path) {
		open.jobs++;
		return open;
	}
	if (open) void letGo(open);
	const handle = openFile(path, 'r');
	// What fails here is the file, not the PDF: it couldn't be read just now.
	const ranges = handle
		.then(async (fh) => new FileRanges(fh, (await fh.stat()).size))
		.catch(() => {
			throw comicWords.unreadable('PDF');
		});
	const task = ranges.then((range) =>
		getDocument({
			range,
			length: range.length,
			disableAutoFetch: true,
			disableStream: true,
			rangeChunkSize: RANGE_CHUNK,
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
	const failed = ranges.then((r) => r.failed);
	const slot: Slot = { path, handle, doc, task, failed, jobs: 1 };
	open = slot;
	doc.catch(() => {
		if (open === slot) open = null;
	});
	failed.catch(() => {
		if (open !== slot) return;
		open = null;
		void letGo(slot);
	});
	return slot;
}

/** `work` in `slot`'s document, or the failure of a read of its file, whichever comes first. */
const within = <T>(slot: Slot, work: Promise<T>): Promise<T> => Promise.race([work, slot.failed]);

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
		const page = await within(
			slot,
			slot.doc.then((doc) => doc.getPage(index + 1))
		);
		return await within(slot, drawn(page, size, signal));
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
		const doc = await within(slot, slot.doc);
		if (doc.numPages > LIMITS.pages) throw comicWords.large('PDF');
		const out: { w: number; h: number }[] = [];
		for (let i = 1; i <= doc.numPages && !signal.aborted; i++) {
			const page = await within(slot, doc.getPage(i));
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
	await letGo(slot);
}

/**
 * pdf.js' document destroyed, then the file's handle closed. A read still
 * under way then fails into its slot's `failed`, which no job is racing: the
 * only job a slot can be let go under is one already refused (`documentOf`).
 */
const letGo = (slot: Slot) =>
	slot.task
		.then((t) => t.destroy())
		.catch(() => {})
		.then(() => slot.handle)
		.then((fh) => fh.close())
		.catch(() => {});
