import { ALL_FORMATS, Input, StreamSource } from 'mediabunny';
import { open, type FileHandle } from 'node:fs/promises';

/**
 * What a kept episode holds, read with no ffmpeg (a tab: doc/ANIME.md, "In a
 * tab and on THIS PHONE"), so the player can say plainly that this browser
 * cannot play its picture or its sound. mediabunny reads the container's
 * headers and each track's own configuration, never a frame, in pieces of
 * the file as `clip.ts` reads it. Imported only where no ffmpeg runs, and
 * only by `await import`, so the self-hosted server never loads it.
 *
 * Named as the workstation's answer names them (`containerType` and
 * `codecString` in `src/lib/server/anime/repack.ts`), for the same question
 * to the same browser. Measured with mediabunny 1.66.7 against ffprobe on the
 * same files: the picture's string is the file's own and exact, read from
 * its decoder configuration (H.264's constraint byte, `avc1.4d400d` where the
 * workstation's ffprobe fields give `avc1.4D000D`; HEVC's sample entry and
 * flags, `hev1.2.4.L60.90` for `hvc1.2.4.L60.B0`; VP9's colour fields, which
 * the short form leaves out), so it is taken as it is. A sound is named by the
 * workstation's table from mediabunny's codec: MP3, which two browsers answer
 * differently, and anything that table does not name are null, unknown.
 */

/** mediabunny's read cache: the headers and the first pieces, never the file. */
const READ_CACHE = 4 * 1024 * 1024;

/** mediabunny's audio codecs, as `codecString` names them; AAC by its own parameter string. */
const SOUNDS: Record<string, string> = {
	opus: 'opus',
	flac: 'flac',
	vorbis: 'vorbis',
	ac3: 'ac-3',
	eac3: 'ec-3'
};

/** A kept file's container and codecs, as `fileTracks` reads them on a computer. */
export type KeptCodecs = {
	type: string | null;
	video: string | null;
	audio: { codec: string | null; channels: number | null }[];
};

/**
 * What the kept file at [path] holds, or null where nothing can be known: a
 * file mediabunny cannot read, one with no picture, or any failure. Never a
 * throw: a file that cannot be read plays as it always has.
 */
export async function keptCodecs(path: string): Promise<KeptCodecs | null> {
	let file: FileHandle | null = null;
	let input: Input | null = null;
	try {
		file = await open(path, 'r');
		const handle = file;
		const size = (await handle.stat()).size;
		input = new Input({
			formats: ALL_FORMATS,
			source: new StreamSource({
				getSize: () => size,
				async read(start, end) {
					const bytes = new Uint8Array(end - start);
					for (let got = 0; got < bytes.length;) {
						const { bytesRead } = await handle.read(bytes, got, bytes.length - got, start + got);
						if (bytesRead === 0) throw new Error('the file ended before its length');
						got += bytesRead;
					}
					return bytes;
				},
				maxCacheSize: READ_CACHE,
				prefetchProfile: 'fileSystem'
			})
		});
		if (!(await input.canRead())) return null;
		const format = (await input.getFormat()).name;
		const video = await input.getPrimaryVideoTrack();
		if (!video) return null;
		const audio = await input.getAudioTracks();
		return {
			// WebM is Matroska, as the workstation's ffprobe reads it (`matroska,webm`).
			type:
				format === 'Matroska' || format === 'WebM'
					? 'video/x-matroska'
					: format === 'MP4'
						? 'video/mp4'
						: null,
			video: await video.getCodecParameterString(),
			audio: await Promise.all(
				audio.map(async (a) => ({
					codec:
						a.codec === 'aac'
							? await a.getCodecParameterString()
							: a.codec
								? (SOUNDS[a.codec] ?? null)
								: null,
					channels: Number.isInteger(a.numberOfChannels) ? a.numberOfChannels : null
				}))
			)
		};
	} catch {
		return null;
	} finally {
		// The handle is closed here, not by the source, so a failure before the
		// source holds it does not leave it open.
		input?.dispose();
		await file?.close().catch(() => {});
	}
}
