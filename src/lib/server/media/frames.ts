import { ALL_FORMATS, CanvasSink, EncodedPacketSink, Input, StreamSource } from 'mediabunny';
import { open } from 'node:fs/promises';

/**
 * A kept episode's frames with no ffmpeg (doc/ANIME.md, "Episode pictures"):
 * mediabunny reads the file through the server's own `node:fs` (in a tab, the
 * browser's storage), WebCodecs decodes, an OffscreenCanvas draws. Only a
 * kept file is read: a sheet of a stream would read the whole episode
 * (doc/PARITY.md, "for a saved episode only"). Loaded by `await import` where
 * `drawsFrames` says so, and nowhere else: Node has no `VideoDecoder`.
 */

/** mediabunny's read cache: a few pieces of the file around what is decoded, never the file. */
const READ_CACHE = 16 * 1024 * 1024;
/** ffmpeg's `-q:v 5` for a sheet, near enough. */
const SHEET_QUALITY = 0.8;

type Canvas = OffscreenCanvas;

/** The kept file as mediabunny's input, read in pieces, never whole. */
async function fileInput(path: string): Promise<Input> {
	const file = await open(path, 'r');
	const size = (await file.stat()).size;
	return new Input({
		formats: ALL_FORMATS,
		source: new StreamSource({
			getSize: () => size,
			async read(start, end) {
				const bytes = new Uint8Array(end - start);
				for (let got = 0; got < bytes.length;) {
					const { bytesRead } = await file.read(bytes, got, bytes.length - got, start + got);
					if (bytesRead === 0) throw new Error('the file ended before its length');
					got += bytesRead;
				}
				return bytes;
			},
			dispose: () => void file.close().catch(() => {}),
			maxCacheSize: READ_CACHE,
			prefetchProfile: 'fileSystem'
		})
	});
}

async function withInput<T>(path: string, use: (input: Input) => Promise<T>): Promise<T> {
	const input = await fileInput(path);
	try {
		return await use(input);
	} finally {
		input.dispose();
	}
}

const bytesOf = async (canvas: Canvas, type: string, quality?: number) =>
	new Uint8Array(await (await canvas.convertToBlob({ type, quality })).arrayBuffer());

/** The file's length in seconds, from its container; null when it has no picture. */
export function lengthOf(path: string): Promise<number | null> {
	return withInput(path, async (input) => {
		if (!(await input.getPrimaryVideoTrack())) return null;
		const s = await input.computeDuration();
		return Number.isFinite(s) && s > 0 ? s : null;
	});
}

/** The frame shown [at] seconds in, whole, as PNG; null past the end or with no picture. */
export function frameAt(path: string, at: number): Promise<Uint8Array | null> {
	return withInput(path, async (input) => {
		const track = await input.getPrimaryVideoTrack();
		if (!track || !(await track.canDecode())) return null;
		const got = await new CanvasSink(track).getCanvas(at);
		return got ? bytesOf(got.canvas as Canvas, 'image/png') : null;
	});
}

export type SheetShape = {
	/** One tile each this many seconds, from 0. */
	everyS: number;
	count: number;
	cols: number;
	w: number;
	h: number;
};

/**
 * The seek preview's sheet as JPEG: tile i is the key frame at or before
 * i × everyS, fitted into w × h on black, `cols` to a row, as ffmpeg's
 * `-skip_frame nokey` sheet is (`spriteArgs`). Only key frames are decoded.
 */
export function sheet(path: string, shape: SheetShape): Promise<Uint8Array | null> {
	return withInput(path, async (input) => {
		const track = await input.getPrimaryVideoTrack();
		if (!track || !(await track.canDecode())) return null;
		const packets = new EncodedPacketSink(track);
		const first = await packets.getFirstPacket({ metadataOnly: true });
		if (!first) return null;
		const keys: number[] = [];
		for (let i = 0; i < shape.count; i++) {
			const key = await packets.getKeyPacket(i * shape.everyS, { metadataOnly: true });
			keys.push((key ?? first).timestamp);
		}
		const rows = Math.ceil(shape.count / shape.cols);
		const out = new OffscreenCanvas(shape.cols * shape.w, rows * shape.h);
		const ctx = out.getContext('2d');
		if (!ctx) throw new Error('no 2d canvas here');
		ctx.fillStyle = '#000';
		ctx.fillRect(0, 0, out.width, out.height);
		const tiles = new CanvasSink(track, { width: shape.w, height: shape.h, fit: 'contain' });
		let i = 0;
		for await (const got of tiles.canvasesAtTimestamps(keys)) {
			if (got)
				ctx.drawImage(
					got.canvas as Canvas,
					(i % shape.cols) * shape.w,
					Math.floor(i / shape.cols) * shape.h
				);
			i++;
		}
		return bytesOf(out, 'image/jpeg', SHEET_QUALITY);
	});
}
