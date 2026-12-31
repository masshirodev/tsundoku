import { mostlyHidden } from '../library/downloads.ts';
import type { Kind } from '../library/kinds.ts';
import { noCase, type Checked } from './check.ts';
import type { Values } from './fields.ts';
import type { Mark } from './merge.ts';
import { placeOf, serverOfFeed, type Place } from './places.ts';
import type { Counts, Manifest } from './records.ts';
import { SOURCE_SWITCHES } from './settings.ts';

/**
 * What a library file holds, gathered in the one pass that checks it
 * (doc/LIBRARY-FILE.md, "The preview"): small enough to keep while the reader
 * decides, so the file isn't read again each time the page asks.
 *
 * `viewOf` then says it as a viewer may see it. **With reveal off that is what
 * the file would hold had it been saved with reveal off**, by the writer's own
 * rule (server/library-file/rule.ts): not only hidden series go, but every
 * shelf, Work, source, extension, repository, server and cloud that is in the
 * file only because of one.
 */

export type FileSeries = {
	title: string;
	kind: Kind;
	/** The source's name, as the series itself has it. */
	source: string;
	hidden: boolean;
	key: string | null;
	/** Every source it is from: its own, its seasons' and its grouped books'. */
	sources: string[];
	/** Its seasons' and its grouped books' keys. */
	partKeys: string[];
	seasonKeys: string[];
	/** What its source calls a season, by the season's key. */
	seasonTitles: ReadonlyMap<string, string>;
	addedAt: number;
	formerKeys: string[];
	place: Place;
	entries: number;
	rating: number;
	favourite: boolean;
	shelves: string[];
	readings: number;
	highlights: Marks;
	/** The bytes of the pictures chosen as its covers: its own, its books' and its volumes'. */
	covers: number;
	/** The ones hidden by themselves, on a series that shows. */
	hiddenHighlights: Marks;
	/**
	 * Each of its keys' season number, by the rule the open reads the file with
	 * (`seasonNumbers`): what the preview maps and pairs the file's seasons by.
	 */
	seasonNumbers: ReadonlyMap<string, number | null>;
	/** Its entries with something to say of reading: what a merge compares. */
	reading: Mark[];
	/** Every entry, in the file's order: what is counted of one, where part of it isn't the viewer's. */
	chapters: Chapter[];
};

/** One entry, as a count needs it: `home` is the key of the book or the season it is (`Mark`). */
export type Chapter = {
	home: string | null;
	/** Its place in `reading`, or null with nothing to say. */
	mark: number | null;
	/** Whether it is a chapter of the list, and not another's copy. */
	listed: boolean;
	read: boolean;
	readings: number;
	highlights: { n: number; pictured: number };
};

/** Highlights, how many of them came with a picture or a clip, and those files' bytes. */
export type Marks = { n: number; pictured: number; bytes: number };
const noMarks = (): Marks => ({ n: 0, pictured: 0, bytes: 0 });

export type FileSource = {
	id: string;
	name: string;
	lang: string;
	/** The package that provides it; null for a plugin's and for one no longer installed there. */
	extension: string | null;
};
export type FilePackage = { id: string; name: string; repo: number | null };
export type FileRepository = { address: string; name: string; of: 'extensions' | 'plugins' };
export type FileServer = {
	name: string;
	catalog: string;
	version: string;
	signIn: string;
	userName: string;
};

type Use = { series: number; hidden: number };

export type Holds = {
	manifest: Manifest;
	counts: Counts;
	series: FileSeries[];
	/** Browsing records: on no count and in no list. Kept for a merge, by their key. */
	browsed: FileSeries[];
	shelves: string[];
	sources: (FileSource & { hiddenSource: boolean; plainSwitch: boolean })[];
	extensions: FilePackage[];
	plugins: FilePackage[];
	extensionRepositories: FileRepository[];
	pluginRepositories: FileRepository[];
	settings: Record<string, string>;
	servers: FileServer[];
	trackers: { service: string; userName: string }[];
	clouds: string[];
	/** The Works' covers: their bytes, their parts, and the part one was taken from. */
	workCovers: { parts: FileSeries[]; of: FileSeries | null; bytes: number }[];
	/** Highlights whose series is gone. */
	orphans: Marks;
	hiddenOrphans: Marks;
	/** The library's series from each source, and how many of them are hidden. */
	uses: Map<string, Use>;
};

/**
 * Each key's season number, from every number that reads it: its facts rows', and,
 * for a series' own key, those of the seasons with no facts row its episodes with
 * no origin of their own are at, read or not. A key read by several numbers (two
 * seasons sharing it, like an own key several seasons fall back to) has none. The
 * one rule for the open, which reads the file's database (`factsOf`, facts.ts), and
 * the preview, which reads the file as it passes (`holdsCollector`).
 */
export function seasonNumbers(
	read: ReadonlyMap<string, ReadonlySet<number | null>>
): Map<string, number | null> {
	const out = new Map<string, number | null>();
	for (const [key, numbers] of read) if (numbers.size === 1) out.set(key, [...numbers][0]);
	return out;
}

/** Notes one more number that reads [key] (`seasonNumbers`). */
export function readsKey(
	read: Map<string, Set<number | null>>,
	key: string,
	season: number | null
): void {
	const numbers = read.get(key) ?? new Set<number | null>();
	read.set(key, numbers);
	numbers.add(season);
}

const text = (v: unknown) => (typeof v === 'string' ? v : '');
const num = (v: unknown) => (typeof v === 'number' ? v : 0);
const orNull = (v: unknown) => (typeof v === 'number' ? v : null);

/** Told every record as it passes (`checked(each)`); `done` answers with what it was told. */
export function holdsCollector(): {
	each(item: Checked): void;
	done(of: { manifest: Manifest; counts: Counts }): Holds;
} {
	const series: FileSeries[] = [];
	const browsed: FileSeries[] = [];
	/** In the file's order, by which its Works name them. */
	const all: FileSeries[] = [];
	const out: Omit<Holds, 'manifest' | 'counts' | 'series' | 'browsed'> = {
		shelves: [],
		sources: [],
		extensions: [],
		plugins: [],
		extensionRepositories: [],
		pluginRepositories: [],
		settings: {},
		servers: [],
		trackers: [],
		clouds: [],
		workCovers: [],
		orphans: noMarks(),
		hiddenOrphans: noMarks(),
		uses: new Map()
	};
	/** The series being read, and the keys of its grouped books. */
	let now: {
		s: FileSeries;
		seasons: Map<number | null, string>;
		/** Every number that reads each of its keys, until it closes (`seasonNumbers`). */
		read: Map<string, Set<number | null>>;
		browsed: boolean;
	} | null = null;
	/** Whose picture the next one is. */
	let picture: { of: Marks; on?: Chapter; counted: boolean } | null = null;
	/** Or it is a chosen cover, which is no highlight's. */
	let cover = false;
	const mark = (of: Marks, on?: Chapter) => {
		of.n++;
		if (on) on.highlights.n++;
		picture = { of, on, counted: false };
	};

	const close = () => {
		if (!now) return;
		const { s } = now;
		s.place = placeOf([s.key, ...s.partKeys]);
		const ids = [s.key, ...s.partKeys].flatMap((k) => {
			const p = placeOf([k]);
			return p.at === 'source' ? [p.id] : [];
		});
		s.sources = [...new Set(ids)];
		s.seasonNumbers = seasonNumbers(now.read);
		// BROWSE counts a source's library series, hidden ones too.
		if (!now.browsed)
			for (const id of s.sources) {
				const u = out.uses.get(id) ?? { series: 0, hidden: 0 };
				out.uses.set(id, { series: u.series + 1, hidden: u.hidden + (s.hidden ? 1 : 0) });
			}
		now = null;
	};

	/** By its number in its series, from 1, as the file names it. */
	const chapterOf = (nth: unknown) =>
		typeof nth === 'number' ? now?.s.chapters[nth - 1] : undefined;

	function each(item: Checked): void {
		if ('bytes' in item) return;
		const { t, v } = item;
		if (t === 'picture' || t === 'picture-end') {
			if (t === 'picture-end' && v.whole && cover)
				if (now) now.s.covers += num(v.bytes);
				else out.workCovers.at(-1)!.bytes += num(v.bytes);
			if (t === 'picture' || !v.whole || !picture) return;
			picture.of.bytes += num(v.bytes);
			// A clip has two files, and is one highlight.
			if (!picture.counted) {
				picture.of.pictured++;
				if (picture.on) picture.on.highlights.pictured++;
			}
			picture.counted = true;
			return;
		}
		picture = null;
		cover = v.coverPicture === true;
		if (!['series', 'entry', 'event', 'highlight'].includes(t)) close();
		if (t === 'series') {
			close();
			const s: FileSeries = {
				title: text(v.title),
				kind: v.kind as Kind,
				source: text(v.source),
				hidden: v.hidden === true,
				key: (v.originKey as string | null) ?? null,
				sources: [],
				partKeys: (v.seasons as Values[]).flatMap((x) => text(x.originKey) || []),
				seasonKeys: (v.seasons as Values[]).flatMap((x) => text(x.originKey) || []),
				seasonTitles: new Map(
					(v.seasons as Values[]).map((x) => [text(x.originKey), text(x.sourceTitle)])
				),
				addedAt: num(v.addedAt),
				formerKeys: (v.formerKeys as Values[]).flatMap((x) => text(x.originKey) || []),
				place: { at: 'computer' },
				entries: 0,
				rating: num(v.rating),
				favourite: v.favourite === true,
				shelves: v.shelves as string[],
				readings: 0,
				highlights: noMarks(),
				hiddenHighlights: noMarks(),
				covers: 0,
				seasonNumbers: new Map(),
				reading: [],
				chapters: []
			};
			const seasons = new Map(
				(v.seasons as Values[]).flatMap((x) =>
					text(x.originKey) ? [[orNull(x.season), text(x.originKey)] as const] : []
				)
			);
			const read = new Map<string, Set<number | null>>();
			for (const [season, key] of seasons) readsKey(read, key, season);
			now = { s, seasons, read, browsed: v.browsed === true };
			(now.browsed ? browsed : series).push(s);
			all.push(s);
		} else if (t === 'entry' && now) {
			const { s } = now;
			const origin = v.origin as Values | null;
			if (origin) s.partKeys.push(text(origin.originKey));
			// A season with no facts row is read by the series' own key, whatever is said of it.
			else if (s.key !== null && !now.seasons.has(orNull(v.season)))
				readsKey(now.read, s.key, orNull(v.season));
			if (v.shadowed !== true) s.entries++;
			const home =
				(origin && text(origin.originKey)) || (now.seasons.get(orNull(v.season)) ?? s.key);
			const said = v.readAt !== null || v.lastOpenedAt !== null || v.unreadAt !== null;
			s.chapters.push({
				home,
				mark: said ? s.reading.length : null,
				listed: v.shadowed !== true,
				read: typeof v.readAt === 'number',
				readings: 0,
				highlights: { n: 0, pictured: 0 }
			});
			if (said)
				s.reading.push({
					url: text(v.sourceUrl),
					file: text(v.file),
					label: text(v.label),
					number: orNull(v.episodeNumber) ?? num(v.position),
					season: orNull(v.season),
					readAt: orNull(v.readAt),
					unreadAt: orNull(v.unreadAt),
					openedAt: orNull(v.lastOpenedAt),
					position: orNull(v.lastPosition),
					offset: orNull(v.lastOffset),
					home,
					formerUrls: [
						text(v.formerUrl),
						...(v.formerUrls as Values[]).map((f) => text(f.formerUrl))
					].filter((u) => u !== '')
				});
		} else if (t === 'event' && now) {
			now.s.readings++;
			const on = chapterOf(v.entry);
			if (on) on.readings++;
		} else if (t === 'highlight' && now) {
			if (v.hidden === true && !now.s.hidden) mark(now.s.hiddenHighlights);
			else mark(now.s.highlights, chapterOf(v.entry));
		} else if (t === 'orphan') mark(v.hidden === true ? out.hiddenOrphans : out.orphans);
		else if (t === 'work' && cover)
			out.workCovers.push({
				parts: (v.series as number[]).map((n) => all[n - 1]),
				of: typeof v.coverPart === 'number' ? all[v.coverPart - 1] : null,
				bytes: 0
			});
		else if (t === 'shelf') out.shelves.push(text(v.name));
		else if (t === 'source')
			out.sources.push({
				id: text(v.id),
				name: text(v.name),
				lang: text(v.lang),
				extension: (v.extension as string | null) ?? null,
				hiddenSource: v.hidden === true,
				plainSwitch: SOURCE_SWITCHES.some(
					(s) => !s.telling && v[s.as] !== false && v[s.as] !== null
				)
			});
		else if (t === 'extension')
			out.extensions.push({ id: text(v.pkg), name: text(v.name), repo: orNull(v.repo) });
		else if (t === 'plugin')
			out.plugins.push({ id: text(v.id), name: text(v.name), repo: orNull(v.repo) });
		else if (t === 'repository')
			out.extensionRepositories.push({
				address: text(v.base),
				name: text(v.name),
				of: 'extensions'
			});
		else if (t === 'plugin-repository')
			out.pluginRepositories.push({ address: text(v.url), name: text(v.name), of: 'plugins' });
		else if (t === 'settings') out.settings = v.values as Record<string, string>;
		else if (t === 'server')
			out.servers.push({
				name: text(v.name),
				catalog: text(v.catalog),
				version: text(v.version),
				signIn: text(v.signIn),
				userName: text(v.userName)
			});
		else if (t === 'tracker')
			out.trackers.push({ service: text(v.service), userName: text(v.userName) });
		else if (t === 'cloud') out.clouds.push(text(v.service));
	}

	return {
		each,
		done({ manifest, counts }) {
			close();
			return { manifest, counts, series, browsed, ...out };
		}
	};
}

/** What the file holds, as a viewer may see it. */
export type View = Pick<
	Holds,
	'series' | 'shelves' | 'extensions' | 'plugins' | 'settings' | 'servers' | 'trackers' | 'clouds'
> & {
	sources: FileSource[];
	repositories: FileRepository[];
	highlights: Marks;
	/** The bytes of the covers that are pictures. */
	covers: number;
};

/** What of a series a viewer is told of, where a part of it is hidden here: its other parts' sources and place. */
export type ToldPart = { sources: readonly string[]; place: Place };

/**
 * `besides`: series this viewer is told nothing of although the file shows them,
 * because the ones they are here are hidden (doc/LIBRARY-FILE.md, "Hidden, four
 * ways"). They are left out of everything counted from the file's series.
 * `parts`: series with a part hidden here, as they are told. A source or a place
 * only such a part or such a series is from is named nowhere, nor the extension
 * and the repository of that source.
 */
export function viewOf(
	h: Holds,
	reveal: boolean,
	besides: ReadonlySet<FileSeries> = new Set(),
	parts: ReadonlyMap<FileSeries, ToldPart> = new Map()
): View {
	const series = h.series.filter((s) => (reveal || !s.hidden) && !besides.has(s));
	const told = (s: FileSeries): ToldPart => parts.get(s) ?? s;
	const marks = [
		h.orphans,
		...series.map((s) => s.highlights),
		...(reveal ? [h.hiddenOrphans, ...series.map((s) => s.hiddenHighlights)] : [])
	];
	const highlights = marks.reduce(
		(a, m) => ({ n: a.n + m.n, pictured: a.pictured + m.pictured, bytes: a.bytes + m.bytes }),
		noMarks()
	);
	/** Whether what stands for these places is there: for none at all, or for one that shows. */
	const stands = (is: (p: Place) => boolean) =>
		reveal || !h.series.some((s) => is(s.place)) || series.some((s) => is(told(s).place));

	const on = new Map<string, boolean>();
	for (const s of h.series)
		for (const name of s.shelves) {
			const k = noCase(name);
			on.set(k, on.get(k) === true || reveal || !(s.hidden || besides.has(s)));
		}
	const shelves = h.shelves.filter((name) => on.get(noCase(name)) !== false);

	/**
	 * A source only what is hidden here is from: a part hidden here, or a series
	 * hidden here as a whole, and no series this viewer is told of.
	 */
	const hiddenHereOnly = (id: string) =>
		([...parts].some(([s, p]) => s.sources.includes(id) && !p.sources.includes(id)) ||
			[...besides].some((s) => s.sources.includes(id))) &&
		!series.some((s) => told(s).sources.includes(id));
	const shown = (id: string, installed: boolean) => {
		if (reveal) return true;
		if (hiddenHereOnly(id)) return false;
		const u = h.uses.get(id) ?? { series: 0, hidden: 0 };
		if (h.sources.some((s) => s.id === id && s.hiddenSource) || mostlyHidden(u)) return false;
		return installed || u.series > u.hidden;
	};
	const plugins = h.plugins.filter((p) => shown(`ln:${p.id}`, true));
	const sources = h.sources.filter((s) => {
		const installed = s.extension !== null || plugins.some((p) => `ln:${p.id}` === s.id);
		// One that isn't installed is named only for what was set on it.
		return shown(s.id, installed) && (reveal || s.extension !== null || s.plainSwitch);
	});
	const extensions = h.extensions.filter(
		(e) => sources.some((s) => s.extension === e.id) || !h.sources.some((s) => s.extension === e.id)
	);
	const repositories = (all: FileRepository[], installed: FilePackage[], going: FilePackage[]) =>
		all.filter(
			(_, i) => !installed.some((p) => p.repo === i + 1) || going.some((p) => p.repo === i + 1)
		);
	return {
		series,
		shelves,
		sources: [
			...sources.map(({ id, name, lang, extension }) => ({
				id,
				// A plugin's own record has its name; what was set on it has only its id.
				name: name || (plugins.find((p) => `ln:${p.id}` === id)?.name ?? ''),
				lang,
				extension
			})),
			...plugins
				.filter((p) => !sources.some((s) => s.id === `ln:${p.id}`))
				.map((p) => ({ id: `ln:${p.id}`, name: p.name, lang: '', extension: null }))
		],
		extensions,
		plugins,
		repositories: [
			...repositories(h.extensionRepositories, h.extensions, extensions),
			...repositories(h.pluginRepositories, h.plugins, plugins)
		],
		settings: h.settings,
		servers: h.servers.filter((server) =>
			stands((p) => p.at === 'server' && serverOfFeed(p.feed, h.servers) === server)
		),
		trackers: h.trackers,
		clouds: h.clouds.filter((c) => stands((p) => p.at === 'cloud' && p.service === c)),
		highlights,
		// As the writer has it: a Work of two that show, and not a hidden part's cover.
		covers:
			series.reduce((n, s) => n + s.covers, 0) +
			h.workCovers
				.filter((w) => {
					const shows = (s: FileSeries) => (reveal || !s.hidden) && !besides.has(s);
					return w.parts.filter(shows).length > 1 && (w.of === null || shows(w.of));
				})
				.reduce((n, w) => n + w.bytes, 0)
	};
}
