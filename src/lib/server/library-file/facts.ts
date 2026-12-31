import type Database from 'better-sqlite3';
import type { Chapter, FileSeries, ToldPart } from '../../library-file/holds.ts';
import {
	finder,
	pair,
	type Facts,
	type HereFacts,
	type Keys,
	type Mark
} from '../../library-file/merge.ts';
import { placeOf } from '../../library-file/places.ts';
import { HIDDEN_SQL } from '../visibility.ts';
import type { Rule } from './rule.ts';

/**
 * What the merge compares (library-file/merge.ts), read from a database: this
 * library's, or the one a file was filled into. Whole tables at a time, since one
 * read a series is thousands of statements.
 */
export type Row = HereFacts & {
	hidden: boolean;
	inLibrary: boolean;
	/** Goes into a file saved now, by the rule REPLACE shares with SAVE. */
	saved: boolean;
	/** `marks`' entries, by their ids. */
	entryIds: number[];
	/**
	 * Each season's number, by its key: the one number that reads it, among its facts
	 * rows' and, for its own key, the seasons with no facts row its episodes are at.
	 * A key read by several numbers (two seasons sharing it) has none. `null` is a
	 * flat list.
	 */
	seasons: ReadonlyMap<string, number | null>;
};

/**
 * The number each key's chapters carry, where they carry one: a key whose chapters
 * carry several has none, since it is no one season.
 */
function numbersOf(marks: readonly Mark[]): Map<string, number | null> {
	const out = new Map<string, number | null>();
	const several = new Set<string>();
	for (const { home, season } of marks) {
		if (home === null || several.has(home)) continue;
		if (!out.has(home)) out.set(home, season);
		else if (out.get(home) !== season) {
			out.delete(home);
			several.add(home);
		}
	}
	return out;
}

export function factsOf(
	db: Database.Database,
	schema: 'main' | 'opened',
	rule: Rule | null = null
): Map<number, Row> {
	const all = <T>(sql: string) => db.prepare(sql).all() as T[];
	const out = new Map<number, Row>();
	for (const s of all<{
		id: number;
		key: string | null;
		title: string;
		at: number;
		kind: string;
		rating: number;
		favourite: number;
		hidden: number;
		lib: number;
		saved: number;
	}>(
		`SELECT s.id, s.origin_key AS key, s.title, s.added_at AS at, s.kind, s.rating, s.favourite, s.in_library AS lib,
			${HIDDEN_SQL} AS hidden, ${rule ? rule.series : '0'} AS saved
		FROM ${schema}.series s JOIN ${schema}.roots r ON r.id = s.root_id WHERE s.reserve_at IS NULL ORDER BY s.id`
	))
		out.set(s.id, {
			id: s.id,
			key: s.key,
			partKeys: [],
			seasonKeys: [],
			formerKeys: [],
			title: s.title,
			addedAt: s.at,
			kind: s.kind,
			rating: s.rating,
			favourite: s.favourite === 1,
			shelves: [],
			marks: [],
			entryIds: [],
			seasons: new Map(),
			hidden: s.hidden === 1,
			inLibrary: s.lib === 1,
			saved: s.saved === 1
		});
	const onto = (
		id: number,
		list: 'partKeys' | 'seasonKeys' | 'formerKeys' | 'shelves',
		v: string
	) => {
		(out.get(id)?.[list] as string[] | undefined)?.push(v);
	};
	const seasonKey = new Map<string, string>();
	/** Every number that reads each key of a series: its facts rows', and its own key's episodes'. */
	const read = new Map<number, Map<string, Set<number | null>>>();
	const readers = (id: number, key: string) => {
		const of = read.get(id) ?? new Map<string, Set<number | null>>();
		read.set(id, of);
		const numbers = of.get(key) ?? new Set<number | null>();
		of.set(key, numbers);
		return numbers;
	};
	for (const r of all<{ id: number; season: number; key: string }>(
		`SELECT series_id AS id, season, origin_key AS key FROM ${schema}.series_season_facts WHERE origin_key IS NOT NULL`
	)) {
		onto(r.id, 'partKeys', r.key);
		onto(r.id, 'seasonKeys', r.key);
		seasonKey.set(`${r.id} ${r.season}`, r.key);
		readers(r.id, r.key).add(r.season);
	}
	for (const r of all<{ id: number; key: string }>(
		`SELECT series_id AS id, origin_key AS key FROM ${schema}.series_former_keys ORDER BY left_at DESC`
	))
		onto(r.id, 'formerKeys', r.key);
	for (const r of all<{ id: number; name: string }>(
		`SELECT x.series_id AS id, c.name FROM ${schema}.collection_series x
		JOIN ${schema}.collections c ON c.id = x.collection_id ORDER BY c.position, c.id`
	))
		onto(r.id, 'shelves', r.name);
	const left = Map.groupBy(
		all<{ id: number; url: string }>(
			`SELECT entry_id AS id, former_url AS url FROM ${schema}.entry_former_urls`
		),
		(r) => r.id
	);
	for (const e of all<{
		id: number;
		series: number;
		url: string;
		former: string;
		file: string;
		label: string;
		number: number;
		season: number | null;
		origin: string | null;
		readAt: number | null;
		unreadAt: number | null;
		openedAt: number | null;
		position: number | null;
		offset: number | null;
	}>(
		`SELECT e.id, e.series_id AS series, e.source_url AS url, e.former_url AS former, e.file, e.label,
			COALESCE(e.episode_number, e.position) AS number, e.season, o.origin_key AS origin,
			e.read_at AS readAt, e.unread_at AS unreadAt, e.last_opened_at AS openedAt,
			e.last_position AS position, e.last_offset AS offset
		FROM ${schema}.entries e LEFT JOIN ${schema}.entry_origins o ON o.entry_id = e.id ORDER BY e.id`
	)) {
		const s = out.get(e.series);
		if (!s) continue;
		if (e.origin !== null) (s.partKeys as string[]).push(e.origin);
		// A season with no facts row is read by the series' own key.
		if (e.origin === null && s.key !== null && !seasonKey.has(`${s.id} ${e.season}`))
			readers(s.id, s.key).add(e.season);
		(s.marks as Mark[]).push({
			url: e.url,
			formerUrls: [e.former, ...(left.get(e.id) ?? []).map((l) => l.url)].filter((u) => u !== ''),
			file: e.file,
			label: e.label,
			number: e.number,
			season: e.season,
			home: e.origin ?? seasonKey.get(`${s.id} ${e.season}`) ?? s.key,
			readAt: e.readAt,
			unreadAt: e.unreadAt,
			openedAt: e.openedAt,
			position: e.position,
			offset: e.offset
		});
		s.entryIds.push(e.id);
	}
	// A key two seasons share, like an own key several seasons fall back to, is no one season.
	for (const [id, of] of read)
		for (const [key, numbers] of of)
			if (numbers.size === 1)
				(out.get(id)?.seasons as Map<string, number | null> | undefined)?.set(key, [...numbers][0]);
	return out;
}

/** A file's series, from what its one pass gathered (holds.ts). */
export const factsInFile = (s: FileSeries): Facts => ({
	key: s.key,
	partKeys: s.partKeys,
	seasonKeys: s.seasonKeys,
	formerKeys: s.formerKeys,
	title: s.title,
	addedAt: s.addedAt,
	kind: s.kind,
	rating: s.rating,
	favourite: s.favourite,
	shelves: s.shelves,
	marks: s.reading
});

/** How much of a file's series a viewer is told of: what is `unsaid` is in none of it. */
export type Tally = {
	chapters: number;
	read: number;
	readings: number;
	highlights: { n: number; pictured: number };
};
export function tallyOf(s: FileSeries, unsaid: (c: Chapter) => boolean): Tally {
	const out = {
		chapters: 0,
		read: 0,
		readings: s.readings,
		highlights: { n: s.highlights.n, pictured: s.highlights.pictured }
	};
	for (const c of s.chapters) {
		if (unsaid(c)) {
			out.readings -= c.readings;
			out.highlights.n -= c.highlights.n;
			out.highlights.pictured -= c.highlights.pictured;
		} else if (c.listed) {
			out.chapters++;
			if (c.read) out.read++;
		}
	}
	return out;
}

export type Match = {
	/** This library's series it is, whose own facts it meets: one the viewer is shown, where any is. */
	to: Row;
	/** Every series here that holds one of its books or seasons, `to` first. */
	rows: Row[];
	/**
	 * A group of the file's whose books are single series here: each book's reading
	 * goes where the book is, and what is the group's own (its rating, its shelves)
	 * goes nowhere.
	 */
	split: boolean;
	moved: boolean;
	/** `to`, with the chapters of every one of `rows`. */
	facts: Facts;
	/** For each of `facts.marks`, its entry's id and its series'. */
	entries: { id: number; series: number }[];
	pairs: (number | null)[];
	/** For each of the file's chapters, the series here it goes to, or null for the file's own. */
	lands: (number | null)[];
	/** The same of any chapter that is paired with none, by the book or the season it is. */
	goes: (home: string | null) => number | null;
	/** For each of the file's chapters, its season's number here (`numberHere`), else the file's. */
	seasons: (number | null)[];
	/**
	 * Where the file's season with this key and this number stands here under a
	 * number of its own: the series that holds it, and that number. Null where the
	 * file's number stays.
	 */
	numberHere: (home: string, season: number | null) => { id: number; season: number | null } | null;
};

/**
 * Finds each of a file's series here, with its chapters paired. One answer for the
 * preview and the write. With reveal off the series shown are asked first, at each
 * step, so one hidden here only ever has what none of them takes.
 */
export function matcher(here: Map<number, Row>, reveal: boolean) {
	const shows = (r: Row) => reveal || !r.hidden;
	const { find, holds } = finder([...here.values()] as (Keys & { id: number })[], (id) =>
		shows(here.get(id)!)
	);
	/** `file`: with its seasons' numbers where it is read from a database; else they are its chapters'. */
	const match = (file: Facts & { seasons?: ReadonlyMap<string, number | null> }): Match | null => {
		const id = find(file);
		const to = id === null ? null : here.get(id)!;
		if (!to) return null;
		const keys = new Set([to.key, ...to.partKeys]);
		// The two know it by different keys: nothing of one's chapters names the other's.
		const moved =
			file.key !== null && !keys.has(file.key) && !file.partKeys.some((k) => keys.has(k));
		const found = [to];
		for (const k of moved ? [] : new Set([file.key, ...file.partKeys])) {
			const other = k === null ? null : holds(k);
			const row = other === null ? null : here.get(other)!;
			if (row && !found.includes(row)) found.push(row);
		}
		const shown = found.filter(shows);
		const rows = [...shown, ...found.filter((r) => !shows(r))];
		const marks = rows.flatMap((r) => r.marks);
		const entries = rows.flatMap((r) => r.entryIds.map((entry) => ({ id: entry, series: r.id })));
		const visible = shown.reduce((a, r) => a + r.marks.length, 0);
		/** The series here that had this key, or has the one the file's left: its own chapters. */
		const before = (home: string): Row | undefined =>
			rows.find((r) => r.formerKeys.includes(home)) ??
			(home === file.key
				? rows.find((r) => file.formerKeys.some((k) => k === r.key || r.partKeys.includes(k)))
				: undefined);
		const split = file.key === null && to.key !== null;
		const goes = (home: string | null): number | null => {
			if (moved) return to.id;
			const at = home === null ? null : holds(home);
			if (at !== null) return at;
			if (split) return null;
			// A season nobody here holds: in another's series it would take that one's key,
			// and the next open would not know it. It comes in as a series of its own.
			const season =
				home !== null &&
				file.key !== null &&
				(home === file.key || file.seasonKeys.includes(home)) &&
				!before(home);
			return season ? null : (home !== null && before(home)?.id) || to.id;
		};
		const theirs = file.seasons ?? numbersOf(file.marks);
		/**
		 * A season is told by its key, and here it can have another number. Not across
		 * keys the two sides know it by (`moved`), nor through a key a series here left,
		 * whose own seasons can be several of the file's.
		 */
		const numberHere = (home: string, season: number | null) => {
			if (moved || (home !== file.key && !file.seasonKeys.includes(home))) return null;
			// A key of the file's whose chapters are several seasons is none of them.
			if (!theirs.has(home) || theirs.get(home) !== season) return null;
			const at = holds(home);
			const n = at === null ? undefined : here.get(at)!.seasons.get(home);
			return at === null || n === undefined || n === season ? null : { id: at, season: n };
		};
		const theirMarks = moved
			? file.marks
			: file.marks.map((mark) => {
					if (mark.home === null) return mark;
					if (holds(mark.home) !== null) {
						const n = numberHere(mark.home, mark.season);
						return n ? { ...mark, season: n.season } : mark;
					}
					const known = before(mark.home)?.key;
					return known ? { ...mark, home: known } : mark;
				});
		const pairs = pair(theirMarks, marks.slice(0, visible), moved);
		if (visible < marks.length) {
			const rest = file.marks.flatMap((_, i) => (pairs[i] === null ? [i] : []));
			const theirs = pair(
				rest.map((i) => theirMarks[i]),
				marks.slice(visible),
				moved
			);
			rest.forEach((i, n) => {
				const at = theirs[n];
				if (at !== null) pairs[i] = visible + at;
			});
		}
		const lands = file.marks.map((mark, i) => {
			const at = pairs[i];
			return at === null ? goes(mark.home) : entries[at].series;
		});
		const seasons = theirMarks.map((mark) => mark.season);
		return {
			to,
			rows,
			split,
			moved,
			facts: { ...to, marks },
			entries,
			pairs,
			lands,
			goes,
			seasons,
			numberHere
		};
	};

	/**
	 * What the viewer is told of it: nothing of a chapter that goes to a series
	 * hidden here, neither what it says here nor what the file says of it. Null when
	 * that is all of it. No `match` when what is left is new to them. `unsaid` is
	 * asked of every chapter of the file's, read or not.
	 */
	const told = (
		file: Facts,
		m: Match | null,
		chapters: readonly Chapter[]
	): {
		file: Facts;
		match: Match | null;
		unsaid: (c: Pick<Chapter, 'mark' | 'home'>) => boolean;
	} | null => {
		if (!m || m.rows.every(shows)) return { file, match: m, unsaid: () => false };
		const rows = m.rows.filter(shows);
		const left = m.lands.flatMap((id, i) => (id === null || shows(here.get(id)!) ? [i] : []));
		const of = { ...file, marks: left.map((i) => file.marks[i]) };
		const kept = new Set(left);
		// One with nothing to say was paired with none: it goes where its book is.
		const unsaid = ({ mark, home }: Pick<Chapter, 'mark' | 'home'>) => {
			if (mark !== null) return !kept.has(mark);
			const at = m.goes(home);
			return at !== null && !shows(here.get(at)!);
		};
		if (rows.length === 0)
			return chapters.some((c) => !unsaid(c)) ? { file: of, match: null, unsaid } : null;
		// The shown ones' chapters come first, so every place kept is still its own.
		const n = rows.reduce((a, r) => a + r.marks.length, 0);
		return {
			file: of,
			unsaid,
			match: {
				...m,
				rows,
				facts: { ...m.facts, marks: m.facts.marks.slice(0, n) },
				entries: m.entries.slice(0, n),
				pairs: left.map((i) => m.pairs[i]),
				lands: left.map((i) => m.lands[i]),
				seasons: left.map((i) => m.seasons[i])
			}
		};
	};
	return { match, told };
}

type Matcher = ReturnType<typeof matcher>;
/** What a viewer is told of one of the file's series, where it is told anything. */
export type Told = NonNullable<ReturnType<Matcher['told']>>;

/**
 * What a viewer is told of each of a file's series (doc/LIBRARY-FILE.md, "Hidden,
 * four ways"): `besides`, those it is told nothing of although the file shows them,
 * and `parts`, those with a part hidden here, as they are told; the rest, with what
 * the matcher found, in `each`. The preview's lists and the ones the open keeps for
 * LEFT TO DO are both `viewOf` these, so they cannot say two things.
 */
export function toldOfFile(
	series: readonly FileSeries[],
	{ match, told }: Matcher
): {
	each: Map<FileSeries, { found: Match | null; t: Told }>;
	besides: Set<FileSeries>;
	parts: Map<FileSeries, ToldPart & { own: boolean }>;
} {
	const each = new Map<FileSeries, { found: Match | null; t: Told }>();
	const besides = new Set<FileSeries>();
	const parts = new Map<FileSeries, ToldPart & { own: boolean }>();
	for (const s of series) {
		const all = factsInFile(s);
		const found = match(all);
		const t = told(all, found, s.chapters);
		if (!t) {
			if (!s.hidden) besides.add(s);
			continue;
		}
		const part = toldPart(s, t.unsaid);
		if (part) parts.set(s, part);
		each.set(s, { found, t });
	}
	return { each, besides, parts };
}

/**
 * What of a series' sources and place a viewer is told of: its own key's and its
 * parts' that go to no series hidden here (`told`). Asked of keys, not of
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
