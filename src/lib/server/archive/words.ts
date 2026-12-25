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
	drawn: (format: string) => new ComicError(m.comic_drawn({ format }), 'pictures')
};
