import { error } from '@sveltejs/kit';
import { spawn } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import type { RequestHandler } from './$types';
import { isRevealed } from '$lib/server/prefs';
import { seenEntryOr404 } from '$lib/server/seen';
import { episodeFile, episodeRow, sidecarSubtitle } from '$lib/server/anime/streams';
import { edition, runsFfmpeg } from '$lib/server/edition';
import { dirname, join } from '$lib/server/fspath';
import { readerSubtitles } from '$lib/library/anime-files';

/**
 * A downloaded episode's subtitle track as WebVTT, read out of its MKV by
 * ffmpeg (doc/ANIME.md, "Downloading"): the player draws subtitles itself, and
 * the file keeps them inside, as Jellyfin reads them. Past the file's own
 * tracks, [n] counts on into the reader's own subtitle files beside it
 * (`readerSubtitles`, doc/ANIME.md "A reader's subtitle files"), each read by
 * ffmpeg as well. The address keeps its one shape (`subtitle/<n>`), which the
 * service worker answers and a device keeps, so the route counts the file's
 * own tracks itself, with one ffprobe per ask. Where no ffmpeg runs (a tab)
 * the episode was kept with its subtitles beside it, and the nth is read
 * from there.
 */
export const GET: RequestHandler = async ({ params, cookies }) => {
	seenEntryOr404(params.entry, isRevealed(cookies));
	const id = Number(params.entry);
	const n = Number(params.n);
	if (!Number.isInteger(id) || !Number.isInteger(n) || n < 0 || n > 31) error(404, 'not found');
	if (!episodeRow(id, isRevealed(cookies))) error(404, 'not found');
	const path = episodeFile(id);
	if (!path) error(404, 'not found');
	let vtt: string | null;
	if (!runsFfmpeg(edition())) vtt = sidecarSubtitle(path, n);
	else {
		const own = await ownSubtitles(path);
		if (own === null) error(404, 'not found');
		if (n < own) vtt = await webvtt(['-i', path, '-map', `0:s:${n}`]);
		else {
			let names: string[] = [];
			try {
				names = readdirSync(dirname(path));
			} catch {
				// The folder went: nothing beside it.
			}
			const beside = readerSubtitles(path, names)[n - own];
			vtt = beside ? await besideVtt(join(dirname(path), beside.name)) : null;
		}
	}
	if (vtt === null) error(404, 'not found');
	return new Response(vtt, {
		headers: { 'content-type': 'text/vtt; charset=utf-8', 'cache-control': 'private, max-age=3600' }
	});
};

/** ffmpeg's WebVTT of [input] (its arguments up to the output), or null where it fails. */
function webvtt(input: string[]): Promise<string | null> {
	return new Promise<string | null>((ok) => {
		const p = spawn(process.env.FFMPEG ?? 'ffmpeg', [
			'-nostdin',
			'-v',
			'error',
			...input,
			'-f',
			'webvtt',
			'pipe:1'
		]);
		let out = '';
		p.stdout.on('data', (b: Buffer) => (out += b.toString()));
		p.on('error', () => ok(null));
		p.on('close', (code) => ok(code === 0 ? out : null));
	});
}

/** How many subtitle tracks the file holds itself, by ffprobe; null where it cannot be read. */
function ownSubtitles(path: string): Promise<number | null> {
	return new Promise((ok) => {
		const p = spawn(process.env.FFPROBE ?? 'ffprobe', [
			...['-v', 'error', '-select_streams', 's', '-show_entries', 'stream=index'],
			...['-of', 'csv=p=0', path]
		]);
		let out = '';
		p.stdout.on('data', (b: Buffer) => (out += b.toString()));
		p.on('error', () => ok(null));
		p.on('close', (code) => ok(code === 0 ? out.split('\n').filter((l) => l.trim()).length : null));
	});
}

/** A subtitle is kilobytes; anything past this beside an episode is not one. */
const BESIDE_MOST = 16 * 1024 * 1024;

/**
 * A reader's file beside the episode as WebVTT, through ffmpeg, so a `.vtt`
 * is validated as an `.srt` is converted. ffmpeg reads text as UTF-8 and
 * drops a line that is not, with no error (measured: a Windows-1252 SRT's
 * accented line vanished, exit 0): a file that is not UTF-8 is read as
 * Windows-1252, the encoding such files most often have, unless it opens
 * with a UTF-16 mark, which ffmpeg reads itself. Shift-JIS and the like are
 * read wrong (doc/ANIME.md, "Limits").
 */
function besideVtt(file: string): Promise<string | null> {
	let bytes: Buffer;
	try {
		if (statSync(file).size > BESIDE_MOST) return Promise.resolve(null);
		bytes = readFileSync(file);
	} catch {
		return Promise.resolve(null);
	}
	const utf16 =
		(bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff);
	let utf8 = true;
	try {
		new TextDecoder('utf-8', { fatal: true }).decode(bytes);
	} catch {
		utf8 = false;
	}
	return webvtt([...(utf8 || utf16 ? [] : ['-sub_charenc', 'CP1252']), '-i', file]);
}
