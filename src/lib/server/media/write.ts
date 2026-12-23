import type { StreamTargetChunk } from 'mediabunny';
import { open } from 'node:fs/promises';

/**
 * An MKV written from its start to its end, as a tab's files are
 * (web/fs-store.js: no write goes back), for everything mediabunny writes
 * where no ffmpeg runs: an episode kept (`keep.ts`) and a clip cut from one
 * (`clip.ts`). Matroska's writer goes back twice, into its first hundred
 * bytes, to say the file's size and where its index is, and its length. So the
 * head stays in memory, the rest goes to a body file, and once the file is
 * whole the head and that body are joined into the file asked for. What it
 * needs while it is made is therefore twice the file (`ROOM_TIMES`, keep.ts).
 */

/** What stays in memory to be written last: Matroska's header, the only part written twice. */
export const HEAD = 1024 * 1024;
/** The most one read or write of the join moves: a slice, as the engine port's. */
const PIECE = 2 * 1024 * 1024;

/**
 * Where mediabunny's writes go: the head (the first `HEAD` bytes) in memory,
 * where Matroska's writer goes back to; everything past it to [body], in
 * order. A write that goes back past the head is refused: the file would be
 * wrong.
 */
export async function headAndBody(body: string) {
	const head = new Uint8Array(HEAD);
	let headEnd = 0;
	let end = HEAD;
	const file = await open(body, 'w');
	const writable = new WritableStream<StreamTargetChunk>({
		async write({ data, position }) {
			let at = position;
			let bytes = data;
			if (at < HEAD) {
				const here = bytes.subarray(0, HEAD - at);
				head.set(here, at);
				headEnd = Math.max(headEnd, at + here.length);
				bytes = bytes.subarray(here.length);
				at += here.length;
			}
			if (bytes.length === 0) return;
			if (at !== end) throw new Error(`the file was written out of order, at ${at} of ${end}`);
			for (let done = 0; done < bytes.length;)
				done += (await file.write(bytes.subarray(done))).bytesWritten;
			end += bytes.length;
		}
	});
	return {
		writable,
		/** How long the file is: the head and the body. */
		size: () => (end > HEAD ? end : headEnd),
		close: () => file.close(),
		head: () => head.subarray(0, headEnd)
	};
}

/** Writes [head] and then [body]'s bytes into [to], a piece at a time. */
export async function joinInto(to: string, head: Uint8Array, body: string, bodyBytes: number) {
	const out = await open(to, 'w');
	try {
		await out.write(head);
		if (bodyBytes > 0) {
			const from = await open(body, 'r');
			try {
				const piece = new Uint8Array(PIECE);
				for (let at = 0; at < bodyBytes;) {
					const { bytesRead } = await from.read(piece, 0, Math.min(PIECE, bodyBytes - at), at);
					if (bytesRead === 0) throw new Error('the file’s body ended early');
					for (let done = 0; done < bytesRead;)
						done += (await out.write(piece.subarray(done, bytesRead))).bytesWritten;
					at += bytesRead;
				}
			} finally {
				await from.close();
			}
		}
	} finally {
		await out.close();
	}
}
