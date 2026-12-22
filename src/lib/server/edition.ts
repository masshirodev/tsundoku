/**
 * Which tsundoku this server is (doc/ANDROID-EDITION.md, "How the server
 * knows it is LOCAL"): the self-hosted one, the web edition in a browser tab,
 * or the web edition inside the phone app, where it is LOCAL, THIS PHONE.
 *
 * The build says self-hosted or web (`__WEB_EDITION__`). Inside the app it is
 * the same web build, so the tab says it at run time: the page that starts
 * the server worker names it `tsundoku-local` when the app's native side is
 * there (web/boot.js), and web/process.js turns that name into
 * `TSUNDOKU_EDITION=local` before any server code runs. A self-hosted server
 * never reads it, so no environment of a computer's can make it LOCAL.
 */
import type { Edition } from '../library/start.ts';

export { downloadsHere } from '../web/room.ts';

export function edition(
	web: boolean = __WEB_EDITION__,
	said: string | undefined = globalThis.process?.env?.TSUNDOKU_EDITION
): Edition {
	if (!web) return 'self';
	return said === 'local' ? 'local' : 'web';
}

/**
 * Whether this edition can run ffmpeg and ffprobe: only the self-hosted one
 * starts a program. Asked before anything that needs one is begun, since
 * finding out at the end costs the source a request each time (doc/ANIME.md,
 * "In a tab and on THIS PHONE").
 */
export const runsFfmpeg = (on: Edition): boolean => on === 'self';

/**
 * Whether this server draws a kept episode's frames itself, with no ffmpeg:
 * an edition without it, in a worker with WebCodecs and an OffscreenCanvas
 * (doc/ANIME.md, "Episode pictures"). Asked of the global scope, since the
 * same edition runs in a browser's worker and, under the tests, in Node, which
 * has neither.
 */
export const drawsFrames = (on: Edition, scope: object = globalThis): boolean =>
	!runsFfmpeg(on) && 'VideoDecoder' in scope && 'OffscreenCanvas' in scope;

/**
 * Whether anything here reads the text of a page (OCR): a child process on the
 * workstation's timer (scripts/ocr.ts). Where nothing ever will, a series has no
 * OCR row to offer it and a page no blocks to wait for (doc/JAPANESE.md).
 */
export const runsOcr = (on: Edition): boolean => on === 'self';

/**
 * Whether the reader can open the folder the server writes to. Where they
 * can't, a trash folder would only hold the space a DELETE was meant to give
 * back, so there a file goes for good (doc/DELETING.md).
 */
export const hasDisk = (on: Edition): boolean => on === 'self';
