import type { SeriesEntry } from './series.ts';
import { runtimeWords, type TmdbTitle } from './tmdb.ts';
import { dayWords } from './surroundings.ts';
import { dayKey } from './history.ts';
import { bytes, bytesOf } from '../i18n/format.ts';
import { m } from '../paraglide/messages.js';

/**
 * A film's screen, the pure part. A film is a series of one entry with no
 * list, so everything a list says elsewhere is said here, once: the one
 * primary cell, the count line, the DOWNLOAD row of one file and the KIND row.
 * Never on a film: an episode list, a NEXT row of its own, FOLLOW, REFRESH,
 * NEXT 10 or an episode count.
 */

type Entry = Pick<SeriesEntry, 'id' | 'readAt' | 'lastPosition' | 'lastOpenedAt' | 'available'> & {
	episode?: { durationS: number | null } | null;
};

/** Minutes as the cell says them: `1 H 58`, `42 MIN`. */
const minutes = (s: number) => runtimeWords(Math.max(1, Math.round(s / 60)));

export type FilmAction = {
	/** `PLAY`, `CONTINUE · 42 MIN LEFT`, `WATCH AGAIN`: the cell's words after its glyph. */
	label: string;
	/** Under it: the length, `1 H 16 OF 1 H 58`, or `WATCHED 3 NOV`. */
	meta: string;
	short: string;
	entry: Entry | null;
	/** Watched: the cell goes quiet, as READ AGAIN does. */
	quiet: boolean;
	/** CONTINUE's 3px on-accent line at its foot: how far in, 0 to 1; null when not begun. */
	progress: number | null;
};

/**
 * The day a film was watched, the reader's own, as HISTORY's days are
 * (`dayKey`): an evening's film is not tomorrow's. `dayWords` reads the year
 * it leaves out from `now` in UTC, as TMDB's dates are, so it is handed a time
 * inside this local year: on a 31 December evening the year is still this one.
 */
function watchedDay(at: number, now: number): string {
	return dayWords(dayKey(new Date(at)), Date.UTC(new Date(now).getFullYear(), 6, 1));
}

/**
 * The one primary cell. The length is the file's when it was measured, else
 * TMDB's runtime, else nothing: a cell never says a length nobody knows.
 */
export function filmAction(entries: Entry[], runtimeMin: number | null, now: number): FilmAction {
	const e = entries[0] ?? null;
	const lengthS = e?.episode?.durationS ?? (runtimeMin ? runtimeMin * 60 : null);
	const length = lengthS ? minutes(lengthS) : '';
	if (!e)
		return {
			label: m.series_lib_play(),
			meta: '',
			short: '',
			entry: null,
			quiet: false,
			progress: null
		};
	if (e.readAt !== null) {
		const watched = m.series_panel_watched_for({ time: watchedDay(e.readAt, now) });
		return {
			label: m.series_panel_watch_again(),
			meta: watched,
			short: watched,
			entry: e,
			quiet: true,
			progress: null
		};
	}
	if (e.lastPosition !== null && e.lastPosition > 0 && lengthS) {
		const left = m.series_lib_time_left({ time: minutes(Math.max(0, lengthS - e.lastPosition)) });
		return {
			label: `${m.series_lib_continue()} · ${left}`,
			meta: m.series_lib_time_of({ at: minutes(e.lastPosition), length }),
			short: left,
			entry: e,
			quiet: false,
			progress: Math.min(1, e.lastPosition / lengthS)
		};
	}
	return {
		label: m.series_lib_play(),
		meta: length,
		short: length,
		entry: e,
		quiet: false,
		progress: null
	};
}

/**
 * The line under the title: `2024 · 1 H 58 · DRAMA`, with `· WATCHED` once it
 * is. With no TMDB link it closes up: `FILM · <SOURCE> · 1 FILE`, nothing
 * dimmed or unknown.
 * The genre is the series' own first one (its source's tags); TMDB's genres
 * are not fetched, so a linked film with none says none.
 */
export function filmCountLine(o: {
	tmdb: Pick<TmdbTitle, 'year' | 'runtime'> | null;
	source: string;
	files: number;
	genre: string | null;
	watched: boolean;
}): string {
	if (!o.tmdb)
		return ['FILM', o.source.toUpperCase(), `${o.files} FILE${o.files === 1 ? '' : 'S'}`]
			.filter(Boolean)
			.join(' · ');
	return [
		o.tmdb.year ? String(o.tmdb.year) : '',
		runtimeWords(o.tmdb.runtime),
		o.genre ? o.genre.toUpperCase() : '',
		o.watched ? 'WATCHED' : ''
	]
		.filter(Boolean)
		.join(' · ');
}

/** What the DOWNLOAD row knows of the one file. */
export type FilmFile =
	| { state: 'none'; bytes: number | null; height: number | null }
	/** `ahead`: the files before it in the queue, when the caller knows; null says nothing of it. */
	| { state: 'queued'; ahead: number | null; bytes: number | null }
	/** `done`: the part that has come, 0 to 1, of `bytes` (null or 0 when the size is not known). */
	| { state: 'downloading'; done: number; bytes: number | null; leftS: number | null }
	| { state: 'failed'; why: string }
	| { state: 'here'; bytes: number; height: number | null };

const size = (b: number | null) => bytes(b ?? 0);

/**
 * The DOWNLOAD row of a film: one file, so the row says
 * where that file is and nothing else, with one cell. PLAY still streams in
 * every state but `here`. A download counts what has come in the total's
 * unit, as every pair of sizes does (`bytesOf`): "0 OF 1.2 GB", "0.4 OF
 * 1.2 GB", and no amount at all while the size is not known.
 */
export function filmDownloadRow(f: FilmFile): { title: string; meta: string; cell: string | null } {
	switch (f.state) {
		case 'none':
			return {
				title: 'Not on this computer',
				meta: ['1 FILE', f.height ? `${f.height}P` : '', size(f.bytes)].filter(Boolean).join(' · '),
				cell: 'DOWNLOAD'
			};
		case 'queued':
			return {
				title: 'Queued',
				meta: [f.ahead ? `${f.ahead} AHEAD OF IT` : '', size(f.bytes)].filter(Boolean).join(' · '),
				cell: 'CANCEL'
			};
		case 'downloading': {
			const pct = Math.round(f.done * 100);
			// No size, no amount: bytesOf would read a total of nothing as "0 B".
			const of = f.bytes ? bytesOf(f.bytes * f.done, f.bytes) : null;
			const got = of ? `${of.part} OF ${of.total}` : '';
			const left = f.leftS ? `${Math.max(1, Math.round(f.leftS / 60))} MIN LEFT` : '';
			return {
				title: `Downloading · ${pct}%`,
				meta: [got, left].filter(Boolean).join(' · '),
				cell: 'CANCEL'
			};
		}
		case 'failed':
			return { title: 'Failed', meta: f.why.toUpperCase(), cell: 'TRY AGAIN' };
		case 'here':
			return {
				title: 'On this computer',
				meta: ['1 FILE', size(f.bytes)].filter(Boolean).join(' · '),
				cell: null
			};
	}
}

/** The KIND row: `Movie`, `MOVIES/ · 1 FILE`, CHANGE. */
export function kindRow(o: { kind: 'movie' | 'show'; folder: string; files: number }): {
	title: string;
	meta: string;
} {
	return {
		// The kind's own name, as the row writes it: `Movie`, `Show`.
		title: `${o.kind[0].toUpperCase()}${o.kind.slice(1)}`,
		meta: `${o.folder.toUpperCase()}/ · ${o.files} FILE${o.files === 1 ? '' : 'S'}`
	};
}
