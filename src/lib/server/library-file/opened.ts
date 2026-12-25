import type Database from 'better-sqlite3';
import { statfsSync } from 'node:fs';
import { noCase } from '../../library-file/check.ts';
import { databaseBytes, roomToOpen, rounded, type Weighs } from '../../library-file/estimate.ts';
import { merged, type Facts, type Verdict } from '../../library-file/merge.ts';
import {
	viewOf,
	type Chapter,
	type FileSeries,
	type FileSource,
	type Holds,
	type ToldPart,
	type View
} from '../../library-file/holds.ts';
import { placeName, placeOf, serverOfFeed, type Place } from '../../library-file/places.ts';
import type { Refusal } from '../../library-file/refusal.ts';
import type { Kind } from '../../library/kinds.ts';
import { SERVICE_NAME } from '../../web/cloud/services.ts';
import { importArea } from '../data-dirs.ts';
import { getDb } from '../db.ts';
import { edition } from '../edition.ts';
import { importRow, shelfNames, type ImportRow, type ImportState } from '../import/backup.ts';
import { libraryRoot } from '../import/index.ts';
import { canSignIn } from '../tracking.ts';
import { IN_LIBRARY_SQL, visibleWhere } from '../visibility.ts';
import { placedSeries, standingOf, whatIsHere, type Here, type Standing } from './here.ts';
import {
	factsInFile,
	factsOf,
	matcher,
	tallyOf,
	type Match,
	type Row as FactsRow,
	type Tally
} from './facts.ts';
import { undoUntil } from './open.ts';
import { lastSaved } from './record.ts';
import { goesIn } from './rule.ts';
import type { FileOutcome, Needs } from './outcome.ts';
import { isSettingKey, settingDefault } from '../settings.ts';
import { addressInFile, whatGoesIn } from './write.ts';

/**
 * What the pages are told of a library file: its preview, its progress, its
 * result, its entry in the IMPORT LOG and UNDO's sheet (doc/LIBRARY-FILE.md,
 * "What the pages are told"). **Every answer is built for its viewer.** The row
 * itself and its `outcome` count hidden series, so neither is ever handed on:
 * with reveal off, a file that holds hidden series and the same one saved
 * without them get the same answers, but for their own name and size.
 */

/** The file as a thing. `from` is null while it is locked. */
export type FileCard = {
	name: string;
	bytes: number;
	from: { install: string; edition: 'self' | 'web' | 'local'; savedAt: number } | null;
};

const cardOf = (row: ImportRow, from: FileCard['from'] | undefined): FileCard => ({
	name: row.fileName,
	bytes: row.fileBytes,
	from: from ? { install: from.install, edition: from.edition, savedAt: from.savedAt } : null
});

// ---- the preview -----------------------------------------------------------------------

/** A source the file's series are from that isn't installed here. */
export type Need = {
	id: string;
	name: string;
	lang: string;
	series: number;
	/** What INSTALL asks for, once a repository added here lists it. */
	found: { pkg: string; repo: string } | null;
	/** A repository the file itself adds, which nobody has read yet. */
	with: string | null;
};

/** Series whose files were on the other device, by where they were. */
export type Elsewhere = {
	at: 'folder' | 'server' | 'cloud' | 'computer';
	name: string;
	series: number;
	/** Whether this edition can reach it at all, once it is set up here. */
	later: boolean;
	here: boolean;
};

export type PreviewSeries = {
	title: string;
	kind: Kind;
	source: string;
	read: number;
	chapters: number;
	shelves: string[];
	standing: Standing;
	/** What happens to it, into a library with series. */
	what: Verdict['what'];
};

/** One line of 02 — WHAT WILL CHANGE. */
export type Example = { title: string } & (
	| {
			what: 'moves' | 'stays' | 'new';
			here: string | null;
			file: string | null;
			after: string | null;
	  }
	| { what: 'rating'; here: number; file: number }
	| { what: 'shelf'; here: string[]; file: string[]; to: string[] }
);

export type MergePreview = {
	fresh: number;
	here: number;
	moves: number;
	stays: number;
	examples: Example[];
	ratings: { differ: number; taken: number };
	/** Shelves only in the file, and the series already here that go on one. */
	shelves: { names: string[]; series: number };
	favourites: number;
	/** ALL DEVICES' settings that aren't as they are here. */
	settings: number;
	replace: {
		/** The series this screen shows here, and those of them the file doesn't have. */
		series: number;
		removed: number;
		/** Read further here: they go back. */
		back: number;
		readings: { here: number; file: number };
	};
	/** SAVE IT FIRST was done since the file was chosen. */
	saved: boolean;
};

export type FilePreview = {
	file: FileCard;
	/** What the open does to the series here. Null into a library that shows none. */
	merge: MergePreview | null;
	/** What the copy for UNDO weighs. */
	copy: number;
	series: number;
	kinds: { kind: Kind; series: number }[];
	from: { sources: number; folders: number; servers: number; clouds: number; computer: boolean };
	withReading: number;
	chaptersRead: number;
	needs: Need[];
	elsewhere: Elsewhere[];
	shelves: string[];
	rated: number;
	favourites: number;
	/** `bytes` is every picture's the file can be opened without: chosen covers' too. */
	highlights: { n: number; pictured: number; bytes: number };
	repositories: string[];
	settings: number;
	signIns: { what: 'tracker' | 'server' | 'cloud'; name: string; later: boolean }[];
	/** What it takes here, with the pictures and without; `free` null where the page knows better. */
	room: { all: number; text: number; free: number | null };
	rows: PreviewSeries[];
};

export const TRACKER_NAME: Record<string, string> = { anilist: 'AniList', mal: 'MyAnimeList' };

const weighs = (v: View): Weighs => ({
	series: v.series.length,
	entries: v.series.reduce((a, s) => a + s.entries, 0),
	readings: v.series.reduce((a, s) => a + s.readings, 0),
	highlights: v.highlights.n,
	pictures: { bytes: v.highlights.bytes + v.covers }
});

/** How much this disk has; null in a browser, which only its own page can ask. */
function freeHere(): number | null {
	if (edition() !== 'self') return null;
	try {
		const { bavail, bsize } = statfsSync(importArea());
		return bavail * bsize;
	} catch {
		return null;
	}
}

const placeLabel = (p: Place, servers: { catalog: string; name: string }[]): string =>
	p.at === 'folder'
		? p.name
		: p.at === 'cloud'
			? SERVICE_NAME[p.service]
			: p.at === 'server'
				? (serverOfFeed(p.feed, servers)?.name ?? hostOf(p.feed))
				: '';
const hostOf = (address: string) => {
	try {
		return new URL(address).host;
	} catch {
		return address;
	}
};

const nameOfSource = (id: string, sources: readonly FileSource[], own: string) =>
	sources.find((s) => s.id === id)?.name || own || id;

const byCount = <T extends { series: number; name: string }>(a: T, b: T) =>
	b.series - a.series || (a.name < b.name ? -1 : 1);

/** What isn't installed here of the sources these series are from. */
function needsOf(
	series: readonly { source: string; sources: readonly string[]; place: Place }[],
	needs: Pick<Needs, 'sources' | 'repositories'> & { repoOf?: (id: string) => string | null },
	here: Here
): Need[] {
	const out = new Map<string, Need>();
	for (const s of series)
		for (const id of s.sources) {
			if (here.installed.has(id)) continue;
			const known = out.get(id);
			if (known) {
				known.series++;
				continue;
			}
			const found = here.found.get(id);
			out.set(id, {
				id,
				name: nameOfSource(id, needs.sources, s.source),
				lang: needs.sources.find((x) => x.id === id)?.lang ?? '',
				series: 1,
				found: found ? { pkg: found.pkg, repo: found.repo } : null,
				with: found ? null : (needs.repoOf?.(id) ?? null)
			});
		}
	return [...out.values()].sort(
		(a, b) => Number(b.found !== null) - Number(a.found !== null) || byCount(a, b)
	);
}

function elsewhereOf(
	series: readonly { place: Place }[],
	servers: { catalog: string; name: string }[],
	here: Here
): Elsewhere[] {
	const out = new Map<string, Elsewhere>();
	for (const { place } of series) {
		if (place.at === 'source') continue;
		// Two feeds of one server are one server.
		const server = place.at === 'server' ? serverOfFeed(place.feed, servers) : null;
		const key = server ? `server ${server.catalog}` : placeName(place);
		const known = out.get(key);
		if (known) {
			known.series++;
			continue;
		}
		out.set(key, {
			at: place.at,
			name: placeLabel(place, servers),
			series: 1,
			later:
				place.at === 'server' ||
				(place.at === 'cloud'
					? here.can.clouds.includes(place.service)
					: place.at === 'folder'
						? here.can.folders
						: here.can.computer),
			here: place.at === 'server' && serverOfFeed(place.feed, here.servers) !== null
		});
	}
	return [...out.values()].sort(byCount);
}

/** The repository of the file that a source's extension or plugin came from, when nothing here lists it. */
function repoOfSource(h: Holds, v: View) {
	return (id: string): string | null => {
		const plugin = id.startsWith('ln:') ? v.plugins.find((p) => `ln:${p.id}` === id) : undefined;
		const pkg = v.sources.find((s) => s.id === id)?.extension;
		const extension = v.extensions.find((e) => e.id === pkg);
		const repo = plugin?.repo
			? h.pluginRepositories[plugin.repo - 1]
			: extension?.repo
				? h.extensionRepositories[extension.repo - 1]
				: undefined;
		return repo?.name ?? null;
	};
}

/** One series as it will be: what the preview counts and lists. */
type Line = {
	s: FileSeries;
	title: string;
	tally: Tally;
	d: Verdict;
	/** The series here it is, or null for one that comes in. */
	m: Match | null;
};

/**
 * One of the file's, or two: a show with a season nobody here holds is the series
 * here, and one of its own for what is left (`goes`, facts.ts), as the write makes it.
 */
function linesOf(
	s: FileSeries,
	t: { file: Facts; match: Match | null },
	found: Match | null,
	tally: Tally,
	unsaid: (c: Chapter) => boolean
): Line[] {
	// Only browsed here: it comes into the library, as a new one does.
	const m = t.match?.to.inLibrary ? t.match : null;
	const one = (file: Facts, pairs?: (number | null)[]) => merged(file, m?.facts ?? null, { pairs });
	const alone = (c: Chapter) =>
		!unsaid(c) && (c.mark === null ? found!.goes(c.home) : found!.lands[c.mark]) === null;
	const apart = t.match && !t.match.split ? s.chapters.filter(alone) : [];
	if (!t.match || apart.length === 0) {
		// Its other seasons are nobody's to speak of: what comes in is what is left.
		const left = found && !found.split && !t.match ? s.chapters.filter((c) => !unsaid(c)) : [];
		return [{ s, title: titleOf(s, left), tally, d: one(t.file, m?.pairs), m }];
	}
	const here = t.match.lands.flatMap((id, i) => (id === null ? [] : [i]));
	const rest = t.match.lands.flatMap((id, i) => (id === null ? [i] : []));
	const marks = (of: number[]) => ({ ...t.file, marks: of.map((i) => t.file.marks[i]) });
	const stays = tallyOf(s, (c) => unsaid(c) || alone(c));
	const { match } = t;
	return [
		{
			s,
			title: s.title,
			tally: stays,
			d: one(
				marks(here),
				here.map((i) => match.pairs[i])
			),
			m
		},
		{
			s,
			title: titleOf(s, apart),
			tally: {
				chapters: tally.chapters - stays.chapters,
				read: tally.read - stays.read,
				readings: tally.readings - stays.readings,
				highlights: {
					n: tally.highlights.n - stays.highlights.n,
					pictured: tally.highlights.pictured - stays.highlights.pictured
				}
			},
			d: merged(marks(rest), null),
			m: null
		}
	];
}

/**
 * What of a series' sources and place a viewer is told of: its own key's and its
 * parts' that go to no series hidden here (`told`, facts.ts). Asked of keys, not of
 * chapters, since a series or a season may have no chapter listed. Null when that
 * is all of them. `own`: whether its own key is one of them, whose source's name it
 * carries.
 */
function toldPart(
	s: FileSeries,
	unsaid: (c: Pick<Chapter, 'mark' | 'home'>) => boolean
): (ToldPart & { own: boolean }) | null {
	// Each key once: a group's every book is one of its keys.
	const keys = [...new Set([s.key, ...s.partKeys])].flatMap((k) => (k === null ? [] : [k]));
	const kept = keys.filter((home) => !unsaid({ mark: null, home }));
	if (kept.length === keys.length) return null;
	const ids = kept.flatMap((k) => {
		const p = placeOf([k]);
		return p.at === 'source' ? [p.id] : [];
	});
	return {
		sources: [...new Set(ids)],
		place: placeOf(kept),
		own: s.key === null || kept.includes(s.key)
	};
}

/** One season of a show comes in under that season's name, where the file has it (swap.ts). */
function titleOf(s: FileSeries, chapters: Chapter[]): string {
	const seasons = new Set(chapters.map((c) => c.home));
	const [only] = seasons;
	return (seasons.size === 1 && only && s.seasonTitles.get(only)) || s.title;
}

export function filePreview(
	row: ImportRow,
	holds: Holds,
	reveal: boolean,
	db: Database.Database = getDb()
): FilePreview {
	const rows = factsOf(db, 'main', goesIn(reveal ? 'all' : 'shown'));
	const { match, told } = matcher(rows, reveal);
	const lines = new Map<FileSeries, Line[]>();
	const whole = new Map<FileSeries, Tally>();
	/** Series here the file has something of, and their chapters it has as read. */
	const matched = new Set<number>();
	const readThere = new Set<number>();
	/** Shown by the file and hidden here: this viewer is told of it nowhere. */
	const besides = new Set<FileSeries>();
	/** With a part hidden here: this viewer is told of the rest. */
	const parts = new Map<FileSeries, ToldPart & { own: boolean }>();
	for (const s of holds.series) {
		const all = factsInFile(s);
		const found = match(all);
		const t = told(all, found, s.chapters);
		if (!t) {
			if (!s.hidden) besides.add(s);
			continue;
		}
		const part = toldPart(s, t.unsaid);
		if (part) parts.set(s, part);
		const tally = tallyOf(s, t.unsaid);
		whole.set(s, tally);
		lines.set(s, linesOf(s, t, found, tally, t.unsaid));
		const m = t.match;
		if (!m) continue;
		for (const r of m.rows) matched.add(r.id);
		t.file.marks.forEach((f, i) => {
			const at = m.pairs[i];
			if (f.readAt !== null && at !== null) readThere.add(m.entries[at].id);
		});
	}
	const v = viewOf(holds, reveal, besides, parts);
	/**
	 * A series as this viewer is told of it. A show is named by its own season's
	 * source; where that season is hidden here, by the first source told of, as the
	 * file names it. A group's name is its books' one name, which no part has alone.
	 */
	const toldOf = (s: FileSeries) => {
		const p = parts.get(s);
		if (!p) return s;
		const first = p.sources[0];
		const named = first === undefined ? '' : (v.sources.find((x) => x.id === first)?.name ?? '');
		return { source: p.own ? s.source : named, sources: p.sources, place: p.place };
	};
	const all = v.series.flatMap((s) => lines.get(s)!);
	const here = whatIsHere(db);
	const kinds = new Map<Kind, number>();
	for (const { s } of all) kinds.set(s.kind, (kinds.get(s.kind) ?? 0) + 1);
	const elsewhere = elsewhereOf(v.series.map(toldOf), v.servers, here);
	const at = (what: Elsewhere['at']) => elsewhere.filter((e) => e.at === what).length;
	// What it weighs is the disk's, and whole; what is counted is the viewer's.
	const about = weighs(v);
	const total = (of: (t: Tally) => number) => all.reduce((a, x) => a + of(x.tally), 0);
	const besideIt = (of: 'n' | 'pictured') =>
		v.series.reduce((a, s) => a + s.highlights[of] - whole.get(s)!.highlights[of], 0);
	// What is here counts as the viewer sees it, or the copy's size would say more.
	const mine = whatGoesIn(db, reveal ? 'all' : 'shown');
	return {
		file: cardOf(row, holds.manifest),
		merge:
			mine.series > 0
				? mergePreview(
						row,
						v,
						all,
						{ rows, matched, readThere, readings: total((t) => t.readings) },
						mine,
						reveal,
						db
					)
				: null,
		copy: rounded(databaseBytes(mine)),
		series: all.length,
		kinds: [...kinds]
			.map(([kind, series]) => ({ kind, series }))
			.sort((a, b) => b.series - a.series || (a.kind < b.kind ? -1 : 1)),
		from: {
			sources: new Set(v.series.flatMap((s) => toldOf(s).sources)).size,
			folders: at('folder'),
			servers: at('server'),
			clouds: at('cloud'),
			computer: at('computer') > 0
		},
		withReading: all.filter((x) => x.tally.read > 0).length,
		chaptersRead: total((t) => t.read),
		needs: needsOf(
			v.series.map(toldOf),
			{ sources: v.sources, repositories: v.repositories, repoOf: repoOfSource(holds, v) },
			here
		),
		elsewhere,
		shelves: v.shelves,
		rated: v.series.filter((s) => s.rating > 0).length,
		favourites: v.series.filter((s) => s.favourite).length,
		highlights: {
			n: v.highlights.n - besideIt('n'),
			pictured: v.highlights.pictured - besideIt('pictured'),
			bytes: v.highlights.bytes + v.covers
		},
		repositories: v.repositories.map((r) => r.name || hostOf(r.address)),
		settings: Object.keys(v.settings).length,
		signIns: [
			...v.trackers.map((t) => ({
				what: 'tracker' as const,
				name: TRACKER_NAME[t.service] ?? t.service,
				later: canTrack(t.service)
			})),
			...v.servers.map((s) => ({ what: 'server' as const, name: s.name, later: true })),
			...v.clouds.map((c) => ({
				what: 'cloud' as const,
				name: SERVICE_NAME[c as keyof typeof SERVICE_NAME] ?? c,
				later: here.can.clouds.includes(c)
			}))
		],
		room: {
			all: rounded(roomToOpen(about, mine, true)),
			text: rounded(roomToOpen(about, mine, false)),
			free: freeHere()
		},
		rows: all.map(({ s, title, tally, d }) => {
			const { source, place, sources } = toldOf(s);
			return {
				title,
				kind: s.kind,
				source,
				read: tally.read,
				chapters: tally.chapters,
				shelves: s.shelves,
				standing: standingOf({ place, sources, files: false }, here),
				what: d.what
			};
		})
	};
}

function mergePreview(
	row: ImportRow,
	v: View,
	all: Line[],
	here: {
		rows: Map<number, FactsRow>;
		matched: Set<number>;
		readThere: Set<number>;
		/** The file's, as the viewer is told of them. */
		readings: number;
	},
	mine: ReturnType<typeof whatGoesIn>,
	reveal: boolean,
	db: Database.Database
): MergePreview {
	const n = (is: (x: (typeof all)[number]) => boolean) => all.filter(is).length;
	// A group whose books are single series here has nothing of its own to compare.
	const whole = all.filter((x) => x.m !== null && !x.m.split);
	const first = (
		is: (x: (typeof all)[number]) => boolean,
		as: (x: (typeof all)[number]) => Example
	) => all.filter(is).slice(0, 1).map(as);
	const read = (x: (typeof all)[number], what: 'moves' | 'stays' | 'new'): Example => ({
		title: x.title,
		what,
		here: x.d.here,
		file: x.d.file,
		after: x.d.after
	});
	const gained = whole.filter((x) => x.d.shelvesGained.length > 0);
	const named = new Set(shelfNames(db, reveal).map(noCase));
	const only = v.shelves.filter((name) => !named.has(noCase(name)));
	const onlySet = new Set(only.map(noCase));
	const saved = [...here.rows.values()].filter((r) => r.saved && r.inLibrary);
	const setting = db.prepare(`SELECT value FROM settings WHERE key = ?`);
	return {
		fresh: n((x) => x.m === null),
		here: n((x) => x.m !== null),
		moves: n((x) => x.d.what === 'moves'),
		stays: n((x) => x.d.what === 'stays'),
		examples: [
			...first(
				(x) => x.d.what === 'moves',
				(x) => read(x, 'moves')
			),
			...first(
				(x) => x.d.what === 'stays',
				(x) => read(x, 'stays')
			),
			...first(
				(x) => x.d.what === 'new',
				(x) => read(x, 'new')
			),
			...whole
				.filter((x) => x.d.ratingsDiffer)
				.slice(0, 1)
				.map((x): Example => ({
					title: x.title,
					what: 'rating',
					here: x.m!.to.rating,
					file: x.s.rating
				})),
			...gained.slice(0, 1).map((x): Example => ({
				title: x.title,
				what: 'shelf',
				here: [...x.m!.to.shelves],
				file: x.s.shelves,
				to: x.d.shelvesGained
			}))
		],
		ratings: {
			differ: whole.filter((x) => x.d.ratingsDiffer).length,
			taken: whole.filter((x) => x.d.ratingTaken).length
		},
		shelves: {
			names: only,
			series: gained.filter((x) => x.d.shelvesGained.some((name) => onlySet.has(noCase(name))))
				.length
		},
		favourites: whole.filter((x) => x.d.favouriteGained).length,
		settings: Object.entries(v.settings).filter(
			([key, value]) =>
				((setting.get(key) as { value: string } | undefined)?.value ??
					(isSettingKey(key) ? settingDefault(key) : '')) !== value
		).length,
		replace: {
			series: saved.length,
			removed: saved.filter((r) => !here.matched.has(r.id)).length,
			back: saved.filter(
				(r) =>
					here.matched.has(r.id) &&
					r.marks.some((k, i) => k.readAt !== null && !here.readThere.has(r.entryIds[i]))
			).length,
			readings: {
				here: mine.readings,
				file: here.readings
			}
		},
		saved: (lastSaved(reveal)?.at ?? 0) > row.createdAt
	};
}

/**
 * Whether this install can sign in to it at all: its own app, or the web
 * build's public one at this server's origin (the tab's, in the server worker),
 * exactly where SETTINGS offers SIGN IN.
 */
const canTrack = (service: string) =>
	(service === 'anilist' || service === 'mal') && canSignIn(service);

// ---- while it runs ---------------------------------------------------------------------

export type FileProgress = {
	file: FileCard;
	state: 'waiting' | 'running';
	step: 'copy' | 'read' | 'write';
	done: number;
	of: number;
	/** What the copy for UNDO weighs, once it is made, with reveal on: hidden series weigh too. */
	copy: number | null;
};

export function fileProgress(row: ImportRow, reveal: boolean): FileProgress {
	const f = row.outcome.file ?? {};
	const [done, of] = f.progress?.[reveal ? 'all' : 'shown'] ?? [0, 0];
	return {
		file: cardOf(row, f.from),
		state: row.state === 'waiting' ? 'waiting' : 'running',
		step: f.step ?? 'copy',
		done,
		of,
		copy: reveal ? (f.copyBytes ?? null) : null
	};
}

// ---- what is left to do ----------------------------------------------------------------

/** One thing the file needs here. `series` wait for it; a row nobody waits for any more is not drawn. */
export type LeftRow =
	| { what: 'repositories'; done: boolean; names: string[] }
	| { what: 'settings'; done: true; n: number }
	| {
			what: 'extensions';
			done: boolean;
			names: string[];
			series: number;
			/** Packages INSTALL asks for; the rest are in no repository read here. */
			install: string[];
			missing: number;
			/** A repository that came with the file has not been read yet, so nothing can be said of what it lists. */
			unread: boolean;
	  }
	| { what: 'tracker'; done: boolean; name: string }
	| { what: 'server'; done: boolean; name: string; series: number; address: string }
	| { what: 'folder'; done: boolean; name: string; series: number }
	/** Hentoid's, EPUBs: in the library folder on a computer (`path`), from a picked one in a tab. */
	| { what: 'computer'; done: boolean; series: number; path: string | null }
	| { what: 'cloud'; done: boolean; name: string; series: number };
export type NotYet = {
	what: 'folder' | 'cloud' | 'computer' | 'tracker';
	name: string;
	series: number;
};

function leftOf(
	importId: number,
	file: FileOutcome,
	reveal: boolean,
	here: Here,
	db: Database.Database
): { left: LeftRow[]; notYet: NotYet[]; standing: Record<Standing, number>; series: number } {
	const needs = file.needs?.[reveal ? 'all' : 'shown'];
	const apart = new Set(reveal ? [] : (file.apart ?? []));
	const series = placedSeries(
		`s.id IN (SELECT series_id FROM import_series WHERE import_id = ?) AND ${visibleWhere(reveal)}`,
		[importId],
		db
	).filter((s) => !apart.has(s.id));
	const standing: Record<Standing, number> = { now: 0, extension: 0, files: 0, 'not-yet': 0 };
	for (const s of series) standing[standingOf(s, here)]++;
	const left: LeftRow[] = [];
	const notYet: NotYet[] = [];
	if (!needs) return { left, notYet, standing, series: series.length };

	if (needs.repositories.length > 0) {
		const asSaved = addressInFile(db);
		const added = new Set(
			(
				db
					.prepare(`SELECT base AS a FROM engine_repos UNION SELECT url FROM novel_repos`)
					.all() as { a: string }[]
			).flatMap((r) => [r.a, asSaved(r.a)])
		);
		left.push({
			what: 'repositories',
			done: needs.repositories.every((r) => added.has(r.address)),
			names: needs.repositories.map((r) => r.name || hostOf(r.address))
		});
	}
	if (file.settings) left.push({ what: 'settings', done: true, n: file.settings });

	const wanted = new Set(series.flatMap((s) => s.sources));
	if (wanted.size > 0) {
		const missing = needsOf(series, needs, here);
		const packages = [...new Set(missing.flatMap((n) => n.found?.pkg ?? []))];
		const names = missing.length > 0 ? missing : sourcesNamed(wanted, needs.sources, series);
		left.push({
			what: 'extensions',
			done: missing.length === 0,
			names: names.map((n) => n.name),
			series: series.filter((s) => s.sources.some((id) => !here.installed.has(id))).length,
			install: packages,
			missing: missing.filter((n) => !n.found).length,
			unread:
				missing.some((n) => !n.found) &&
				db
					.prepare(
						`SELECT 1 FROM engine_repos WHERE checked_at IS NULL AND failed_at IS NULL
						UNION ALL SELECT 1 FROM novel_repos WHERE checked_at IS NULL AND failed_at IS NULL`
					)
					.get() !== undefined
		});
	}
	for (const t of needs.trackers) {
		const name = TRACKER_NAME[t.service] ?? t.service;
		const done =
			db.prepare(`SELECT 1 FROM tracker_accounts WHERE service = ?`).get(t.service) !== undefined;
		if (done || canTrack(t.service)) left.push({ what: 'tracker', done, name });
		else notYet.push({ what: 'tracker', name, series: 0 });
	}

	const groups = new Map<string, { place: Place; series: typeof series; server: string }>();
	for (const s of series) {
		if (s.place.at === 'source') continue;
		const server = s.place.at === 'server' ? serverOfFeed(s.place.feed, needs.servers) : null;
		const key = server ? `server ${server.catalog}` : placeName(s.place);
		const g = groups.get(key) ?? {
			place: s.place,
			series: [],
			server: server?.catalog ?? (s.place.at === 'server' ? s.place.feed : '')
		};
		g.series.push(s);
		groups.set(key, g);
	}
	for (const { place, series: of, server } of [...groups.values()].sort(
		(a, b) => b.series.length - a.series.length
	)) {
		const name = placeLabel(place, needs.servers);
		const n = of.length;
		const now = of.filter((s) => standingOf(s, here) === 'now').length;
		const later = of.some((s) => standingOf(s, here) !== 'not-yet');
		if (!later) {
			if (place.at !== 'server' && place.at !== 'source')
				notYet.push({ what: place.at, name, series: n });
		} else if (place.at === 'server')
			left.push({ what: 'server', done: now === n, name, series: n, address: server });
		else if (place.at === 'folder') left.push({ what: 'folder', done: now > 0, name, series: n });
		else if (place.at === 'cloud')
			left.push({ what: 'cloud', done: here.clouds.has(place.service), name, series: n });
		else if (place.at === 'computer')
			left.push({
				what: 'computer',
				done: now > 0,
				series: n,
				path: edition() === 'self' ? libraryRoot() : null
			});
	}
	return { left, notYet, standing, series: series.length };
}

/** The sources' names once all of them are installed. */
const sourcesNamed = (
	ids: Set<string>,
	sources: readonly FileSource[],
	series: readonly { source: string; sources: string[] }[]
) =>
	[...ids].map((id) => ({
		name: nameOfSource(id, sources, series.find((s) => s.sources.includes(id))?.source ?? '')
	}));

// ---- the result, and the log's entry ---------------------------------------------------

export type FileEntry = {
	kind: 'file';
	id: number;
	jobId: number | null;
	at: number;
	origin: string;
	state: ImportState;
	file: FileCard;
	/** Of the file, as it runs or when it stopped: what the viewer may count. */
	done: number;
	of: number;
	/** Series it brought that are here now: new, and read further than they were. */
	series: number;
	fresh: number;
	moved: number;
	refusal: Refusal | null;
	failure: FileOutcome['failure'] | 'cut-off' | null;
	/** When the library was as UNDO puts it back, and until when it can. */
	undo: { at: number; until: number } | null;
	undone: { at: number; to: number } | null;
	left: LeftRow[];
};

export function fileEntry(
	row: ImportRow,
	reveal: boolean,
	here: Here | null = null,
	db: Database.Database = getDb()
): FileEntry {
	const f = row.outcome.file ?? {};
	const [done, of] = f.progress?.[reveal ? 'all' : 'shown'] ?? [0, 0];
	const stands = row.state === 'done' && !f.undone;
	const now = stands ? leftOf(row.id, f, reveal, here ?? whatIsHere(db), db) : null;
	const until = undoUntil(row.id, Date.now(), db);
	return {
		kind: 'file',
		id: row.id,
		jobId: row.jobId,
		at: row.finishedAt ?? row.startedAt ?? row.createdAt,
		origin: row.origin,
		state: row.state,
		file: cardOf(row, f.from),
		done,
		of,
		series: now?.series ?? 0,
		...(stands ? broughtBy(row.id, f, reveal, db) : { fresh: 0, moved: 0 }),
		refusal: f.refusal ?? null,
		failure: row.state === 'failed' ? (f.failure ?? 'cut-off') : null,
		undo: until !== null && f.copiedAt ? { at: f.copiedAt, until } : null,
		undone: f.undone && f.copiedAt ? { at: f.undone, to: f.copiedAt } : null,
		left: now?.left ?? []
	};
}

/** Of a merge: how many were new, and how many it moved forward. */
function broughtBy(id: number, f: FileOutcome, reveal: boolean, db: Database.Database) {
	const moved = new Set(f.moved ?? []);
	const apart = new Set(reveal ? [] : (f.apart ?? []));
	const all = db
		.prepare(
			`SELECT s.id, i.created FROM import_series i JOIN series s ON s.id = i.series_id
			JOIN roots r ON r.id = s.root_id WHERE i.import_id = ? AND ${visibleWhere(reveal)}`
		)
		.all(id) as { id: number; created: number }[];
	const shown = all.filter((s) => !apart.has(s.id));
	return {
		fresh: shown.filter((s) => s.created === 1).length,
		moved: shown.filter((s) => moved.has(s.id)).length
	};
}

export type FileResult = {
	entry: FileEntry;
	took: number | null;
	standing: Record<Standing, number>;
	notYet: NotYet[];
	/** The file is still here, to open again after one that stopped. */
	again: boolean;
};

export function fileResult(
	row: ImportRow,
	reveal: boolean,
	db: Database.Database = getDb()
): FileResult {
	const f = row.outcome.file ?? {};
	const here = whatIsHere(db);
	const now =
		row.state === 'done' && !f.undone
			? leftOf(row.id, f, reveal, here, db)
			: { standing: { now: 0, extension: 0, files: 0, 'not-yet': 0 }, notYet: [] };
	return {
		entry: fileEntry(row, reveal, here, db),
		took: row.startedAt && row.finishedAt ? row.finishedAt - row.startedAt : null,
		standing: now.standing,
		notYet: now.notYet,
		again: row.state === 'failed' && row.stored !== ''
	};
}

// ---- UNDO's sheet ----------------------------------------------------------------------

export type UndoSheet = {
	at: number;
	until: number;
	/** The series that came in and are still here. */
	series: number;
	shelves: number;
	/** Chapters read since, and series that came in some other way since. */
	read: number;
	added: number;
	/** Reading it moved forward goes back; or what it replaced comes back. */
	moved: boolean;
	replaced: boolean;
};

export function undoSheet(
	id: number,
	reveal: boolean,
	db: Database.Database = getDb()
): UndoSheet | null {
	const row = importRow(id, db);
	const f = row?.outcome.file;
	const until = undoUntil(id, Date.now(), db);
	if (!row || !f?.copiedAt || until === null) return null;
	const seen = `${IN_LIBRARY_SQL} AND ${visibleWhere(reveal)}`;
	const n = (sql: string, ...args: unknown[]) => (db.prepare(sql).get(...args) as { n: number }).n;
	const from = `FROM series s JOIN roots r ON r.id = s.root_id`;
	const made = new Set((f.needs?.[reveal ? 'all' : 'shown'].shelves ?? []).map(noCase));
	return {
		at: f.copiedAt,
		until,
		moved: broughtBy(id, f, reveal, db).moved > 0,
		replaced: f.replaced === true,
		series: n(
			`SELECT COUNT(*) AS n ${from} JOIN import_series i ON i.series_id = s.id
			WHERE i.import_id = ? AND i.created = 1 AND ${seen}`,
			id
		),
		shelves: (db.prepare(`SELECT name FROM collections`).all() as { name: string }[]).filter((c) =>
			made.has(noCase(c.name))
		).length,
		read: n(
			`SELECT COUNT(*) AS n ${from} JOIN entries e ON e.series_id = s.id
			WHERE e.shadowed = 0 AND e.read_at > ? AND ${seen}`,
			row.finishedAt ?? f.copiedAt
		),
		added: n(
			`SELECT COUNT(*) AS n ${from} WHERE s.added_at > ? AND ${seen}
				AND s.id NOT IN (SELECT series_id FROM import_series WHERE import_id = ?)`,
			row.finishedAt ?? f.copiedAt,
			id
		)
	};
}

// ---- THE LAST OPEN DIDN'T FINISH -------------------------------------------------------

export type Unfinished = { id: number; done: number; of: number; again: boolean };

/**
 * The last file opened here, when its open was cut off and nobody was told yet:
 * for the library's band, in a tab and on THIS PHONE, where closing it is what
 * cuts one off. One that failed by itself said so on its own page.
 */
export function unfinishedOpen(
	reveal: boolean,
	db: Database.Database = getDb()
): Unfinished | null {
	if (edition() === 'self') return null;
	const last = db
		.prepare(
			`SELECT id FROM imports WHERE app = 'tsundoku' AND state != 'read' ORDER BY id DESC LIMIT 1`
		)
		.get() as { id: number } | undefined;
	const row = last ? importRow(last.id, db) : null;
	const f = row?.outcome.file;
	if (row?.state !== 'failed' || f?.seen || f?.failure) return null;
	const [done, of] = f?.progress?.[reveal ? 'all' : 'shown'] ?? [0, 0];
	return { id: row.id, done, of, again: row.stored !== '' };
}
