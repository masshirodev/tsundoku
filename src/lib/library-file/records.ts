import {
	count,
	flag,
	list,
	mendShape,
	needed,
	object,
	oneOf,
	readShape,
	text,
	time,
	whole,
	type Clean,
	type Field,
	type Shape,
	type Values
} from './fields.ts';
import { damaged, LibraryFileRefused } from './refusal.ts';
import { edition, lastChoice, settingsField, SOURCE, type LastChoice } from './settings.ts';
import { columnsOf, type TableName } from './tables.ts';

/**
 * The records of a library file (doc/LIBRARY-FILE.md, "The records"): one JSON
 * object a line, `t` its type. Most of a record's fields are a table's columns
 * (tables.ts); what is here is which record carries which table, and what
 * points at what.
 *
 * **Nothing carries a database id.** The nth `series` record is series n, the
 * nth `entry` after it is its entry n, and so on, so nothing in the file says
 * how many rows were left out.
 */

/**
 * The format's own number, apart from the app's version: "newer" is decided by
 * it. A field an older reader may pass over does not raise it; a change one
 * would get wrong does, with a step in STEPS for the files before it.
 *
 * 2: a clip's subtitles, a `picture` of a kind format 1's `oneOf` refuses.
 * 3: a clip's still as `png`, which format 2's check refuses (`PICTURES`).
 */
export const FORMAT = 3;

/** A record of format n as records of n + 1. A file climbs one step a number. */
export type Step = (record: Values) => Values[];
export const STEPS: Record<number, Step> = {
	// Format 2 only added a kind of picture: every record of 1 is one of 2 as it is.
	1: (r) => [r],
	// Format 3 only let a clip's still be PNG: every record of 2 is one of 3 as it is. A step
	// sees no bytes, so a PNG still a writer of 2 typed `webp` stays `webp`.
	2: (r) => [r]
};

/** A row's number in the file: the first is 1. */
const nth = whole(1, 1e9);
const nthOrNull: Field<number | null> = {
	def: null,
	read: (v) => (v === null ? null : nth.read(v)),
	mend: (v) => (v === null || v === undefined ? null : Number(v))
};

const tag: Field<Values> = object(columnsOf('tags').shape);
const tags = list(tag, 5_000);

/** A table whose rows belong to one series or one entry, inside its record. */
export type Child = {
	/** Its name in the record. */
	as: string;
	table: TableName;
	/** The columns no two of its rows share: the rest of the table's primary key. */
	unique?: readonly string[];
	/** The most rows; without it, the table holds one. */
	most?: number;
};

export const SERIES_CHILDREN: readonly Child[] = [
	{ as: 'link', table: 'series_links' },
	{ as: 'linkDecision', table: 'link_decisions' },
	{ as: 'tmdb', table: 'series_tmdb_links' },
	{ as: 'tmdbSearch', table: 'tmdb_link_searches' },
	{ as: 'offersDeclined', table: 'tmdb_offers_declined', unique: ['offer'], most: 5_000 },
	{ as: 'ranobe', table: 'ranobe_links' },
	{ as: 'ranobeDecision', table: 'ranobe_decisions' },
	{ as: 'seasons', table: 'series_season_facts', unique: ['season'], most: 5_000 },
	{ as: 'seasonLinks', table: 'series_season_links', unique: ['season', 'part'], most: 5_000 },
	{
		as: 'seasonDecisions',
		table: 'season_link_decisions',
		unique: ['season', 'part'],
		most: 5_000
	},
	{ as: 'formerKeys', table: 'series_former_keys', unique: ['origin_key'], most: 5_000 },
	{ as: 'player', table: 'series_player' },
	{ as: 'ocr', table: 'series_ocr', unique: ['pack'], most: 100 },
	{ as: 'removedDays', table: 'history_removed', unique: ['day'], most: 50_000 }
];

export const ENTRY_CHILDREN: readonly Child[] = [
	{ as: 'origin', table: 'entry_origins' },
	{ as: 'formerUrls', table: 'entry_former_urls', unique: ['former_url'], most: 5_000 },
	{ as: 'opds', table: 'opds_books' },
	{ as: 'languageFound', table: 'language_found' }
];

const childShape = (children: readonly Child[]): Shape =>
	Object.fromEntries(
		children.map((c): [string, Field] => {
			const row = object(columnsOf(c.table).shape);
			const none: Field<Values | null> = {
				def: null,
				read: (v) => row.read(v),
				mend: (v, clean) => (v ? row.mend(v, clean) : null)
			};
			return [c.as, (c.most ? list(row, c.most) : none) as Field];
		})
	);

/** The counts of what was written: in the last record, and what the reader counted. */
export const COUNTS = [
	'series',
	'hidden',
	'browsed',
	'entries',
	'events',
	'highlights',
	'pictures',
	'pictureBytes',
	'missingPictures',
	'shelves',
	'works',
	'people',
	'repositories',
	'extensions',
	'plugins',
	'sources',
	'servers',
	'trackers',
	'clouds'
] as const;
export type Counts = Record<(typeof COUNTS)[number], number>;
export const noCounts = () => Object.fromEntries(COUNTS.map((c) => [c, 0])) as Counts;

const highlight: Shape = { ...columnsOf('highlights').shape, hidden: flag };

export const RECORDS = {
	/** First: what wrote it. */
	library: {
		format: needed(whole(1, 1e9)),
		app: text(100),
		install: text(200),
		edition: needed(edition),
		savedAt: time
	},
	series: {
		...columnsOf('series').shape,
		hidden: flag,
		/** Not in the library: in HISTORY only, opened from a source without ADD. */
		browsed: flag,
		coverEntry: nthOrNull,
		/** A picture chosen as its cover: the `picture` record right after this one is its bytes. */
		coverPicture: flag,
		tags,
		shelves: list(needed(text(1_000)), 5_000),
		...childShape(SERIES_CHILDREN)
	},
	entry: {
		...columnsOf('entries').shape,
		editionOf: nthOrNull,
		coverPicture: flag,
		tags,
		...childShape(ENTRY_CHILDREN)
	},
	event: { ...columnsOf('reading_events').shape, entry: nthOrNull },
	/** Of the series before it. */
	highlight: { ...highlight, entry: nthOrNull },
	/** Of a series that is gone: it belongs to none. */
	orphan: highlight,
	/**
	 * Of the highlight before it, or the cover of the series, the entry or the
	 * Work before it; its bytes follow, then `picture-end`. A clip's `subtitle`
	 * is one of the sidecars a tab keeps beside its copy, after it: its language
	 * and its number among that language's, which name it where it is opened
	 * (`subtitleSidecar`), as nothing else from the file names a file.
	 */
	picture: {
		what: needed(oneOf(['copy', 'still', 'cover', 'subtitle'])),
		type: needed(oneOf(['webp', 'mkv', 'png', 'vtt'])),
		// A language's tag is 35 characters at most (RFC 5646, 4.4.1).
		lang: text(35),
		k: whole(1, 99, 1)
	},
	/** `whole` is false when the file changed while it was read: what came is not the picture. */
	'picture-end': { bytes: count, whole: flag },
	/** In the sidebar's order. */
	shelf: columnsOf('collections').shape,
	work: {
		...columnsOf('works').shape,
		series: needed(list(nth, 10_000)),
		coverPicture: flag,
		/** The series its cover was taken from, or none: one of the reader's own. */
		coverPart: nthOrNull
	},
	person: columnsOf('person_favourites').shape,
	/** Series GROUP is not to offer together. */
	'not-a-group': {
		...columnsOf('suggestion_dismissals').shape,
		series: needed(list(nth, 10_000))
	},
	/** A series that is not the next part of a Work. */
	'not-a-part': {
		...columnsOf('work_dismissals').shape,
		work: needed(nth),
		series: needed(nth)
	},
	/** Two books whose question is answered: `[series, entry]` each. */
	settled: {
		...columnsOf('dupe_decisions').shape,
		a: needed(list(nth, 2)),
		b: needed(list(nth, 2))
	},
	settings: {
		values: settingsField as Field,
		last: { def: {}, read: lastChoice, mend: lastChoice } as Field<LastChoice>
	},
	/** Extensions' (Mihon's and Aniyomi's). */
	repository: columnsOf('engine_repos').shape,
	/** LNReader plugins'. */
	'plugin-repository': columnsOf('novel_repos').shape,
	extension: { ...columnsOf('engine_extensions').shape, repo: nthOrNull },
	plugin: { ...columnsOf('novel_plugins').shape, repo: nthOrNull },
	source: SOURCE,
	server: columnsOf('opds_servers').shape,
	tracker: columnsOf('tracker_accounts').shape,
	cloud: columnsOf('cloud_source').shape,
	/** Last. */
	end: Object.fromEntries(COUNTS.map((c) => [c, count]))
} as const satisfies Record<string, Shape>;

export type RecordType = keyof typeof RECORDS;
/** `size` is its line's length, for whoever holds several. */
export type LibraryRecord = { t: RecordType; v: Values; size: number };

export type Manifest = {
	format: number;
	/** The app's version that wrote it. */
	app: string;
	/** The install's name: a computer's, a browser's, a phone's. */
	install: string;
	edition: 'self' | 'web' | 'local';
	savedAt: number;
};

/** A record's line, its values mended to ones the reader takes. */
export const lineOf = (t: RecordType, from: Values, clean: Clean): string =>
	JSON.stringify({ t, ...mendShape(RECORDS[t], from, clean) });

/** How deep a line's brackets go, by its text: asked before it is parsed. */
export function depthOf(line: string): number {
	let depth = 0;
	let deepest = 0;
	let quoted = false;
	for (let i = 0; i < line.length; i++) {
		const c = line.charCodeAt(i);
		if (quoted) {
			if (c === 92) i++;
			else if (c === 34) quoted = false;
		} else if (c === 34) quoted = true;
		else if (c === 123 || c === 91) deepest = Math.max(deepest, ++depth);
		else if (c === 125 || c === 93) depth--;
	}
	return deepest;
}

/** A line as an object with a type, or a refusal. */
export function parseLine(line: string, depth: number): Values & { t: string } {
	if (depthOf(line) > depth)
		throw new LibraryFileRefused({ reason: 'too-large', what: 'depth', limit: depth });
	let v: unknown;
	try {
		v = JSON.parse(line);
	} catch {
		throw damaged('a record that isn’t JSON');
	}
	if (typeof v !== 'object' || v === null || Array.isArray(v) || !Object.hasOwn(v, 't'))
		throw damaged('a record with no type');
	if (typeof (v as Values).t !== 'string') throw damaged('a record with no type');
	return v as Values & { t: string };
}

/** The object as this format's record. */
export function readRecord(v: Values & { t: string }, size = 0): LibraryRecord {
	if (!Object.hasOwn(RECORDS, v.t)) throw damaged(`a record of no known type`);
	const t = v.t as RecordType;
	return { t, v: readShape(RECORDS[t], v), size };
}
