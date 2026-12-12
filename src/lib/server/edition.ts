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
import type { SourceFamily } from '../library/kinds.ts';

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
 * Whether this edition keeps what a source family serves (doc/DOWNLOADS.md,
 * "Where each edition downloads"). The one answer behind every door that would
 * queue: the queue refuses a chapter it would never fetch, and each screen is
 * handed this with what it loads. Asked by family, never by kind.
 */
const DOWNLOADS: Record<Edition, readonly SourceFamily[]> = {
	self: ['mihon', 'lnreader', 'aniyomi'],
	web: ['mihon'],
	local: []
};
export const downloadsHere = (on: Edition, family: SourceFamily): boolean =>
	DOWNLOADS[on].includes(family);

/**
 * Whether the reader can open the folder the server writes to. Where they
 * can't, a trash folder would only hold the space a DELETE was meant to give
 * back, so there a file goes for good (doc/DELETING.md).
 */
export const hasDisk = (on: Edition): boolean => on === 'self';
