import { spawn } from 'node:child_process';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { muxArgs } from '../../src/lib/library/anime-files';

/** An input of a mux: a file in the parts folder, and the language its track is tagged with. */
export type MuxTrack = { file: string; lang: string };

/** A loopback site over a parts folder, and the mux a download runs over it. */
export type LoopbackMux = {
	/** The site's own address, `http://127.0.0.1:<port>`, for a case that asks it itself. */
	from: string;
	/**
	 * Muxes [out] from the parts named, with `muxArgs`' own arguments, as a
	 * download does: [video] first, then each of [audio] as its own input,
	 * tagged with its language. With [audio] empty, every sound of [video]
	 * is kept (`-map 0:a?`), as a download of a file whose sound is inside it
	 * is. Rejects with [out]'s name when ffmpeg ends with anything but 0.
	 */
	mux(out: string, o: { video: string; audio: MuxTrack[]; title: string }): Promise<void>;
	/** Ends every connection the site holds, then the site itself. */
	close(): Promise<void>;
};

/**
 * A test world's episodes muxed as a download muxes them (`muxArgs`, in
 * src/lib/library/anime-files.ts), so the file a case plays or copies is
 * the one a download would have written.
 *
 * Why over loopback: `muxArgs` puts its `-headers` before every input, since
 * a download's inputs are tsundoku's own proxy, and ffmpeg 9 refuses that
 * option before a local file. So the inputs are served, as the proxy serves
 * them, from a plain HTTP site on 127.0.0.1 at a port the OS gives.
 *
 * What it serves: the files of [parts] whose names are lower-case letters,
 * digits and dashes ending in `.webm`, `.mka`, `.mkv` or `.ts`, with their
 * length and no content type (ffmpeg probes the bytes; measured the same
 * as with one); anything else is a 404. A parts folder holds only what the
 * test made, so the caller names the folder, its files and each output.
 *
 * Each caller closes it once its muxes are done (a world's `beforeAll`), or
 * in its `afterAll` when its cases mux as they go. It imports no `test`, so
 * a spec of any runner may use it, and `muxArgs` by path, since Playwright
 * resolves no `$lib`.
 */
export async function loopbackMux(parts: string): Promise<LoopbackMux> {
	const site: Server = createServer((req, res) => {
		const url = req.url ?? '/';
		const p = join(parts, url.slice(1));
		if (!/^\/[a-z0-9-]+\.(webm|mka|mkv|ts)$/.test(url) || !existsSync(p))
			return res.writeHead(404).end();
		res.writeHead(200, { 'content-length': statSync(p).size });
		createReadStream(p).pipe(res);
	});
	await new Promise<void>((ok) => site.listen(0, '127.0.0.1', ok));
	const from = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
	return {
		from,
		mux: (out, o) =>
			new Promise<void>((ok, no) => {
				const p = spawn(
					'ffmpeg',
					muxArgs({
						video: `${from}/${o.video}`,
						videoKind: 'file',
						audio: o.audio.map((a) => ({ url: `${from}/${a.file}`, lang: a.lang })),
						subtitles: [],
						header: 'X-Made-Up: 1',
						out,
						title: o.title,
						hlsReader: []
					}),
					{ stdio: 'ignore' }
				);
				p.once('error', no);
				p.once('close', (code) => (code === 0 ? ok() : no(new Error(`mux of ${out}: ${code}`))));
			}),
		close: async () => {
			site.closeAllConnections();
			await new Promise((ok) => site.close(ok));
		}
	};
}
