import { m } from '../../paraglide/messages.js';
import { ComicError } from './cache.ts';

/**
 * Why a comic doesn't open, as the reader is told it (pages/index.ts' 415) and
 * the scan logs it. Built when it is thrown, never at module scope: the
 * language is the request's (doc/I18N.md, "Writing a screen's words").
 * `format` is the word the file is known by: CBR, 7Z, CBT, PDF.
 */
export const comicWords = {
	broken: (format: string) => new ComicError(m.comic_broken({ format }), 'broken'),
	locked: (format: string) => new ComicError(m.comic_locked({ format }), 'locked'),
	large: (format: string) => new ComicError(m.comic_large({ format }), 'large'),
	/** Past the time limit: as far as the reader can tell, too large to open. */
	slow: (format: string) => new ComicError(m.comic_large({ format }), 'large'),
	/** A PDF with a page that is not one picture, on a computer, which has nothing to draw it with. */
	drawn: (format: string) => new ComicError(m.comic_drawn({ format }), 'pictures'),
	/**
	 * An encrypted PDF on a computer, which takes nothing from one, that asks
	 * no password to open (or whose lock it can't tell): never called locked.
	 */
	encrypted: (format: string) => new ComicError(m.comic_encrypted({ format }), 'encrypted'),
	/**
	 * A file whose bytes couldn't be read just now: moved off the phone,
	 * changed since the folder was read, a cloud range refused, or a decoder
	 * the browser wouldn't start. Never damage, and never "still there".
	 */
	unreadable: (format: string) => new ComicError(m.comic_unreadable({ format }), 'unreadable'),
	/**
	 * Its pages refused by the storage for want of room (cache.ts' `noRoom`):
	 * said whatever the comic's size, since a small one in a full share meets
	 * it too, and in words every edition can say (a tab's share, THIS PHONE's).
	 */
	full: (format: string) => new ComicError(m.comic_full({ format }), 'full')
};
