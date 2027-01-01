import type { Values } from './fields.ts';
import { LIMITS, type Limits } from './limits.ts';
import type { Item } from './pieces.ts';
import {
	COUNTS,
	ENTRY_CHILDREN,
	FORMAT,
	noCounts,
	parseLine,
	readRecord,
	SERIES_CHILDREN,
	STEPS,
	type Child,
	type Counts,
	type LibraryRecord,
	type Manifest,
	type RecordType,
	type Step
} from './records.ts';
import { damaged, LibraryFileRefused, tooLarge } from './refusal.ts';
import { camel } from './tables.ts';
import { subtitleSidecar } from '../library/anime-files.ts';

/**
 * What a library file must be, record by record (doc/LIBRARY-FILE.md, "What
 * the check refuses"): both passes of the reader go through here, so what
 * fills a database is exactly what was checked.
 */

/** What the passes are given: a record, or some of the bytes of the picture before. */
export type Checked = LibraryRecord | { bytes: Uint8Array };

const OF_SERIES: readonly RecordType[] = [
	'entry',
	'event',
	'highlight',
	'picture',
	'picture-end',
	'series'
];

/** SQLite's NOCASE: ASCII's letters only. */
export const noCase = (v: string) => v.replace(/[A-Z]/g, (c) => c.toLowerCase());

/** The parts of a person's or a tag's name as one, apart from any other pair's. */
const pair = (a: unknown, b: unknown) => JSON.stringify([a, b]);

/** Each record type's own count, for the last record to agree with. */
const COUNTED: Partial<Record<RecordType, keyof Counts>> = {
	entry: 'entries',
	event: 'events',
	highlight: 'highlights',
	orphan: 'highlights',
	shelf: 'shelves',
	work: 'works',
	person: 'people',
	repository: 'repositories',
	'plugin-repository': 'repositories',
	extension: 'extensions',
	plugin: 'plugins',
	source: 'sources',
	server: 'servers',
	tracker: 'trackers',
	cloud: 'clouds'
};

/** What a highlight's files may be: a page's copy, a clip's, its still and its subtitles. */
const PICTURES = new Set([
	'page copy webp',
	'clip copy mkv',
	'clip still webp',
	// A tab whose browser answers PNG when asked for WebP keeps a clip's still as PNG.
	'clip still png',
	'clip subtitle vtt',
	// A browser with no WebP encoder keeps a chosen cover as PNG.
	'series cover webp',
	'series cover png'
]);

/**
 * A clip's subtitle by the name a reader gives it beside its copy, in one case:
 * two that would be one file (`en` and `EN`, `en.us` and `enus`, `''` and
 * `und`) are one subtitle twice, on any computer's disk. The writer keys by it
 * too, so what it writes is what this lets through.
 */
export const sidecarKey = (lang: string, k: number): string =>
	subtitleSidecar('c.mkv', lang, k).toLowerCase();
const subtitleKey = (v: Values) => `subtitle ${sidecarKey(v.lang as string, v.k as number)}`;

function once(children: readonly Child[], v: Values): void {
	for (const c of children) {
		if (!c.unique) continue;
		const names = c.unique.map(camel);
		const rows = v[c.as] as Values[];
		if (new Set(rows.map((r) => JSON.stringify(names.map((n) => r[n])))).size !== rows.length)
			throw damaged(`${c.as} twice`);
	}
}

export async function* check(
	items: AsyncIterable<Item>,
	opts: { limits?: Limits; format?: number; steps?: Record<number, Step> } = {}
): AsyncGenerator<Checked, { manifest: Manifest; counts: Counts }> {
	const limits = opts.limits ?? LIMITS;
	const format = opts.format ?? FORMAT;
	const steps = opts.steps ?? STEPS;

	let manifest: Manifest | null = null;
	let from = format;
	let ended = false;
	/** The series are over: what stands apart from them follows, and points back at them. */
	let after = false;
	const counts = noCounts();
	const otherCounts = { others: 0, series: 0 };
	const entriesOf: number[] = [];

	/** The series being read: its entries so far, and the furthest one anything named. */
	let entries = 0;
	let named = 0;
	const keys = new Set<string>();
	const shelvesNamed = new Set<string>();
	const seen = new Set<string>();
	const used = new Set<number>();
	let repositories = 0;
	let pluginRepositories = 0;
	let works = 0;
	/** The highlight a picture may follow, or the series or entry that says it has one, and which of its files came. */
	let highlight: { kind: string; had: Set<string> } | null = null;
	let picture: { bytes: number; cover: boolean } | null = null;
	const covered = (v: Values) => {
		if (v.coverPicture === true) highlight = { kind: 'series', had: new Set() };
	};

	const unique = (what: string, name: string) => {
		const k = `${what} ${name}`;
		if (seen.has(k)) throw damaged(`${what} twice`);
		seen.add(k);
	};
	const closeSeries = () => {
		if (named > entries) throw damaged('an entry that isn’t there');
		if (otherCounts.series > 0) entriesOf.push(entries);
		entries = 0;
		named = 0;
	};
	const entryNamed = (n: unknown) => {
		if (typeof n === 'number') named = Math.max(named, n);
	};
	const inFile = (list: number[]) => {
		if (new Set(list).size !== list.length) throw damaged('a series named twice');
		for (const n of list) if (n > entriesOf.length) throw damaged('a series that isn’t there');
	};
	const isKey = (k: unknown) => {
		if (typeof k !== 'string') return;
		if (keys.has(k)) throw damaged('a series’ key twice');
		keys.add(k);
	};

	function one({ t, v }: LibraryRecord): void {
		if (OF_SERIES.includes(t) && after && !(t === 'picture' || t === 'picture-end'))
			throw damaged('a series’ record out of place');
		if (!OF_SERIES.includes(t) && !after) {
			closeSeries();
			after = true;
			highlight = null;
		}
		const counted = COUNTED[t];
		if (counted) counts[counted]++;
		if (counts.entries > limits.entries) throw tooLarge('entries', limits.entries);
		if (counts.events > limits.events) throw tooLarge('events', limits.events);
		if (counts.highlights > limits.highlights) throw tooLarge('highlights', limits.highlights);
		if (after && !t.startsWith('picture') && t !== 'orphan' && ++otherCounts.others > limits.others)
			throw tooLarge('records', limits.others);
		if (t !== 'picture') {
			if (t !== 'picture-end') highlight = null;
		}

		if (t === 'series') {
			closeSeries();
			if (++otherCounts.series > limits.series) throw tooLarge('series', limits.series);
			if (v.browsed) counts.browsed++;
			else counts.series++;
			if (v.hidden && !v.browsed) counts.hidden++;
			isKey(v.originKey);
			entryNamed(v.coverEntry);
			for (const s of v.shelves as string[]) shelvesNamed.add(noCase(s));
			once(SERIES_CHILDREN, v);
			covered(v);
		} else if (t === 'entry') {
			if (otherCounts.series === 0) throw damaged('an entry of no series');
			entries++;
			if (v.editionOf === entries) throw damaged('an edition of itself');
			entryNamed(v.editionOf);
			once(ENTRY_CHILDREN, v);
			covered(v);
		} else if (t === 'event') {
			if (otherCounts.series === 0) throw damaged('a reading of no series');
			entryNamed(v.entry);
		} else if (t === 'highlight' || t === 'orphan') {
			if (t === 'highlight' && otherCounts.series === 0) throw damaged('a highlight of no series');
			if (t === 'highlight') entryNamed(v.entry);
			// The database's own CHECK: a page and a clip have no colour.
			if (v.kind !== 'quote' && v.colour !== null) throw damaged('a colour on no quote');
			highlight = { kind: v.kind as string, had: new Set() };
		} else if (t === 'picture') {
			const what = `${highlight?.kind} ${String(v.what)} ${String(v.type)}`;
			const cover = v.what === 'cover';
			// A cover and a still are one of their highlight's whatever their type, a subtitle one by its name.
			const had = cover
				? 'cover'
				: v.what === 'subtitle'
					? subtitleKey(v)
					: v.what === 'still'
						? `${highlight?.kind} still`
						: what;
			if (!highlight || !PICTURES.has(what) || highlight.had.has(had))
				throw damaged('a picture of nothing before it');
			// Beside its copy, which a reader keeps first.
			if (v.what === 'subtitle' && !highlight.had.has('clip copy mkv'))
				throw damaged('a subtitle of no copy');
			highlight.had.add(had);
			picture = { bytes: 0, cover };
		} else if (t === 'picture-end') {
			if (!picture || picture.bytes !== v.bytes) throw damaged('a picture of another size');
			if (v.whole) {
				counts.pictures++;
				counts.pictureBytes += picture.bytes;
			} else counts.missingPictures++;
			picture = null;
		} else if (t === 'shelf') unique('shelf', noCase(v.name as string));
		else if (t === 'work') {
			works++;
			const parts = v.series as number[];
			inFile(parts);
			if (parts.length < 2) throw damaged('a Work of one');
			for (const n of parts) {
				if (used.has(n)) throw damaged('a series in two Works');
				used.add(n);
			}
			if (typeof v.coverPart === 'number') inFile([v.coverPart]);
			covered(v);
		} else if (t === 'person') unique('person', pair(v.namespace, v.value));
		else if (t === 'not-a-group') {
			inFile(v.series as number[]);
			unique('not-a-group', [...(v.series as number[])].sort((a, b) => a - b).join());
		} else if (t === 'not-a-part') {
			if ((v.work as number) > works) throw damaged('a Work that isn’t there');
			inFile([v.series as number]);
			unique('not-a-part', `${v.work} ${v.series}`);
		} else if (t === 'settled') {
			const sides = [v.a, v.b] as number[][];
			for (const [s, e, ...more] of sides)
				if (s === undefined || e === undefined || more.length || !(e <= (entriesOf[s - 1] ?? 0)))
					throw damaged('a book that isn’t there');
			if (pair(...(sides[0] as [number, number])) === pair(...(sides[1] as [number, number])))
				throw damaged('a book settled with itself');
			unique('settled', sides.map(String).sort().join(' '));
		} else if (t === 'settings') unique('settings', '');
		else if (t === 'repository') {
			repositories++;
			unique('repository', v.base as string);
		} else if (t === 'plugin-repository') {
			pluginRepositories++;
			unique('plugin-repository', v.url as string);
		} else if (t === 'extension') {
			unique('extension', v.pkg as string);
			if (((v.repo as number | null) ?? 0) > repositories)
				throw damaged('a repository that isn’t there');
		} else if (t === 'plugin') {
			unique('plugin', v.id as string);
			if (((v.repo as number | null) ?? 0) > pluginRepositories)
				throw damaged('a repository that isn’t there');
		} else if (t === 'source') unique('source', v.id as string);
		else if (t === 'tracker' || t === 'cloud') unique(t, v.service as string);
		else if (t === 'end') {
			for (const s of shelvesNamed)
				if (!seen.has(`shelf ${s}`)) throw damaged('a shelf that isn’t there');
			for (const c of COUNTS)
				if (c !== 'missingPictures' && v[c] !== counts[c]) throw damaged(`its count of ${c}`);
			// A picture that couldn't be opened has no record, so only its writer knows of it.
			if ((v.missingPictures as number) < counts.missingPictures)
				throw damaged('its count of pictures');
			counts.missingPictures = v.missingPictures as number;
			ended = true;
		}
	}

	for await (const item of items) {
		if (ended) throw damaged('something after its end');
		if ('bytes' in item) {
			// `picture` is set inside `one`, which the compiler doesn't follow.
			const open = picture as { bytes: number; cover: boolean } | null;
			if (!open) throw damaged('bytes of no picture');
			open.bytes += item.bytes.length;
			const most = open.cover ? limits.coverBytes : limits.pictureBytes;
			if (open.bytes > most) throw tooLarge('picture', most);
			yield item;
			continue;
		}
		const raw = parseLine(item.line, limits.depth);
		if (!manifest) {
			if (raw.t !== 'library') throw damaged('a start that isn’t a library’s');
			const n = raw.format;
			if (typeof n !== 'number' || !Number.isInteger(n) || n < 1) throw damaged('its format');
			if (n > format)
				throw new LibraryFileRefused({
					reason: 'newer',
					format: n,
					app: typeof raw.app === 'string' ? raw.app.slice(0, 100) : null
				});
			from = n;
		}
		let climbed: Values[] = [raw];
		for (let n = from; n < format; n++) {
			const step = steps[n];
			if (!step) throw new Error(`library file: no step from format ${n}`);
			climbed = climbed.flatMap(step);
		}
		for (const c of climbed) {
			const record = readRecord(c as Values & { t: string }, item.line.length);
			if (picture && record.t !== 'picture-end') throw damaged('a record inside a picture');
			if (!manifest) {
				if (record.t !== 'library') throw damaged('a start that isn’t a library’s');
				manifest = { ...(record.v as unknown as Manifest), format: from };
			} else if (record.t === 'library') throw damaged('two starts');
			else one(record);
			yield record;
		}
	}
	if (!manifest || !ended) throw damaged('no end');
	return { manifest, counts };
}
