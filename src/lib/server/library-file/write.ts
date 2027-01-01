import type Database from 'better-sqlite3';
import { readdirSync, statSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { dirname, join } from '../fspath.ts';
import { noCase, sidecarKey } from '../../library-file/check.ts';
import { seal } from '../../library-file/container.ts';
import { key as keyField, web, type Clean, type Values } from '../../library-file/fields.ts';
import { LIMITS } from '../../library-file/limits.ts';
import { pack, type Item } from '../../library-file/pieces.ts';
import {
	ENTRY_CHILDREN,
	FORMAT,
	lineOf,
	noCounts,
	SERIES_CHILDREN,
	type Child,
	type Counts,
	type Manifest,
	type RecordType
} from '../../library-file/records.ts';
import {
	isSourceId,
	LAST_CHOICE,
	lastChoice,
	settingFits,
	SOURCE_SWITCHES
} from '../../library-file/settings.ts';
import { camel, columnsOf, type TableName } from '../../library-file/tables.ts';
import { subtitleSidecar } from '../../library/anime-files.ts';
import { kindFacts, type Kind } from '../../library/kinds.ts';
import { rootOf, SERVICES } from '../../web/cloud/services.ts';
import type { highlightsArea } from '../data-dirs.ts';
import { clipSidecars, copyFile, folderOf, type Folder } from '../highlights.ts';
import { keyOf, listServers, serverFor } from '../opds/servers.ts';
import { feedOfKey } from '../opds/library.ts';
import { isUnder } from '../paths.ts';
import { hasPicture, NO_PICTURE } from '../series-covers.ts';
import { coverPicturesArea } from '../data-dirs.ts';
import { goesIn, type Mode, type Rule } from './rule.ts';

/**
 * Writes the library to a file, a piece at a time (doc/LIBRARY-FILE.md,
 * "Saving").
 *
 * **Other requests run between its reads**: it holds no transaction, because
 * `getDb()` is the one connection the app has. So each series is read whole in
 * one synchronous step that asks the rule itself, and what stands apart from
 * any series (shelves, Works, people, sources) is decided at the end, from
 * what was written.
 */
export type SaveOptions = {
	mode: Mode;
	/** Highlights' pictures and clips, and the chosen covers. Text and notes always go in. */
	pictures: boolean;
	/** Locks the file. Never an empty string: the caller refuses that. */
	password?: string | null;
	/** Where the copies are: `highlightsArea()`. */
	area: ReturnType<typeof highlightsArea>;
	/** The app's version, the install's name, its edition, and when. */
	by: Omit<Manifest, 'format'>;
	/** The password's rounds; the specs' to lower. */
	rounds?: number;
	/**
	 * Told what is in the file so far, after each series and each picture, and
	 * once more, `whole`, with the counts its last record holds
	 * (saves.ts). The same object every time: copy what is kept.
	 */
	watch?: (counts: Readonly<Counts>, whole: boolean) => void;
};

type Row = Values;

/**
 * How long the reads run before other requests are let in, in ms. Rarely: in a
 * browser `setImmediate` is a pause of 100 ms (web/process.js).
 */
const HELD_MOST = 200;

/** What one picture read gives at a time. */
const PICTURE_READ = 1024 * 1024;

/** The file, made as it is read: an abandoned save stops where it is. */
export function saveLibrary(db: Database.Database, opts: SaveOptions): ReadableStream<Uint8Array> {
	if (opts.password === '') throw new Error('library file: an empty password locks nothing');
	const lock = opts.password ? { password: opts.password, rounds: opts.rounds } : null;
	const bytes = seal(pack(libraryItems(db, opts)), lock);
	return new ReadableStream<Uint8Array>(
		{
			async pull(c) {
				const { done, value } = await bytes.next();
				if (done) c.close();
				else c.enqueue(value);
			},
			async cancel() {
				await bytes.return(undefined);
			}
		},
		// Nothing is read ahead of whoever takes it.
		{ highWaterMark: 0 }
	);
}

/**
 * An address with no way in: a server's key, where the app keeps it in the
 * catalog's address (Kavita's), written `{key}` as the rest of the library
 * writes it. A `user:password@` goes wherever an address is written (fields.ts).
 */
export function cleanOf(db: Database.Database): Clean {
	const keys = listServers(db).flatMap((s) => {
		const key = keyOf(s);
		return [
			...(key ? [key, encodeURIComponent(key)] : []),
			...(s.signIn.kind === 'key' && s.signIn.key.length >= 8 ? [s.signIn.key] : [])
		];
	});
	return (address) => keys.reduce((a, key) => a.split(key).join('{key}'), address);
}

/** A value in an address's query that lets somebody in, by its name. */
const WAY_IN = /([?&][^=&#]*(?:key|token|secret|pass|auth|sig)[^=&#]*=)[^&#]*/gi;
/** A repository's or a server's own address: any way in is taken out of its query too. */
const bare = (address: unknown) => String(address ?? '').replace(WAY_IN, '$1{key}');

/**
 * An address as a file has it: what tells that a repository in one is a repository
 * here, whose own address may hold a key.
 */
export const addressInFile = (db: Database.Database): ((address: string) => string) => {
	const clean = cleanOf(db);
	return (address) => web.mend(bare(address), clean) as string;
};

/** A table's rows with a column of the file's names, as its record's values. */
const named = (row: Row): Values =>
	Object.fromEntries(Object.entries(row).map(([k, v]) => [camel(k), v]));

/**
 * A child table's rows as the record holds them: cleaning an address or a key
 * can leave none, or make two the same, and the reader takes neither.
 */
function childRows(c: Child, rows: Row[], clean: Clean): Values[] {
	if (rows.length === 0) return [];
	const { shape } = columnsOf(c.table);
	const keyed = shape.originKey?.def === undefined && 'originKey' in shape;
	const unique = (c.unique ?? []).map(camel);
	const seen = new Set<string>();
	return rows.map(named).filter((r) => {
		if (keyed && keyField.mend(r.originKey, clean) === null) return false;
		if (unique.length === 0) return true;
		const k = JSON.stringify(unique.map((u) => shape[u].mend(r[u], clean)));
		return !seen.has(k) && !!seen.add(k);
	});
}

/** What was written, for what follows the series and points back at them. */
type Written = {
	/** A series' number in the file, by its id. */
	series: Map<number, number>;
	/** Books' `[series, entry]`, by the entry's id: what the duplicates' answers name. */
	books: Map<number, [number, number]>;
	/** Shelves named, by their name as the database compares it. */
	shelves: Map<string, string>;
	/** Artists, circles and authors of the library's series. */
	people: Set<string>;
	highlights: Set<number>;
	/** Keys as they are, so a series deleted and added again while this runs isn't in twice. */
	keys: Set<string>;
	/** Keys as the file has them: no two series share one there either. */
	cleanKeys: Set<string>;
};

const person = (namespace: unknown, value: unknown) => `${String(namespace)}\n${String(value)}`;

type Picture = {
	what: 'copy' | 'still' | 'cover' | 'subtitle';
	type: 'webp' | 'mkv' | 'png' | 'vtt';
	/** The file itself; '' when its name leads nowhere. */
	path: string;
	/** A subtitle's language, and its number among that language's. */
	lang?: string;
	k?: number;
};
type Line = { line: string; pictures?: Picture[] };

export async function* libraryItems(
	db: Database.Database,
	opts: Omit<SaveOptions, 'password' | 'rounds'>
): AsyncGenerator<Item> {
	const rule = goesIn(opts.mode);
	const clean = cleanOf(db);
	const counts = noCounts();
	const line = (t: RecordType, v: Values) => lineOf(t, v, clean);
	const written: Written = {
		series: new Map(),
		books: new Map(),
		shelves: new Map(),
		people: new Set(),
		highlights: new Set(),
		keys: new Set(),
		cleanKeys: new Set()
	};

	const beside = sidecarLister();
	async function* out(lines: Line[]): AsyncGenerator<Item> {
		for (const l of lines) {
			yield { line: l.line };
			if (!opts.pictures) continue;
			// A clip's subtitles, after its pictures: only beside a copy that went whole,
			// or they would arrive with no row naming them.
			const after: Picture[] = [];
			for (const p of l.pictures ?? []) {
				const whole = yield* pictureItems(p, counts, line);
				if (whole && p.what === 'copy' && p.type === 'mkv') after.push(...beside(p.path, counts));
				opts.watch?.(counts, false);
			}
			for (const p of after) {
				yield* pictureItems(p, counts, line);
				opts.watch?.(counts, false);
			}
		}
	}

	yield { line: line('library', { format: FORMAT, ...opts.by }) };
	let since = performance.now();
	const series = seriesReader(db, rule, line, clean, written, counts, opts.pictures, opts.area);
	for (let last = 0; ;) {
		const next = series(last);
		if (!next) break;
		last = next.id;
		yield* out(next.lines);
		opts.watch?.(counts, false);
		if (performance.now() - since > HELD_MOST) {
			await new Promise((resolve) => setImmediate(resolve));
			since = performance.now();
		}
	}
	// Read before the orphans' pictures: what they point at is as it is now.
	const rest = restOf(db, rule, line, written, counts, opts.pictures);
	yield* out(rest);
	const orphans = orphanReader(db, rule, line, written, counts, opts.area);
	for (let last = 0; ;) {
		const next = orphans(last);
		if (!next) break;
		last = next.last;
		yield* out(next.lines);
	}
	yield { line: line('end', counts) };
	opts.watch?.(counts, true);
}

/**
 * A chosen picture goes in after its record. Left out, or gone from the disk,
 * the file says nothing of it, and what opens it has the automatic cover.
 */
function coverOf(
	row: Row,
	pictures: boolean
): { row: Row; coverPicture: number; pictures?: Picture[] } {
	const name = row.cover_picture as string;
	if (name === '') return { row, coverPicture: 0 };
	if (!pictures || !hasPicture(name))
		return { row: { ...row, ...NO_PICTURE, cover_page: null }, coverPicture: 0 };
	return {
		row,
		coverPicture: 1,
		pictures: [{ what: 'cover', type: pictureType(name), path: join(coverPicturesArea(), name) }]
	};
}

/**
 * A chosen cover's or a clip's still's type, by its file's extension: whatever
 * keeps one names it by what it is (a browser with no WebP encoder keeps PNG).
 */
function pictureType(name: string): 'png' | 'webp' {
	return name.endsWith('.png') ? 'png' : 'webp';
}

/** The next series after an id, with everything that is its own, or null at the end. */
function seriesReader(
	db: Database.Database,
	rule: Rule,
	line: (t: RecordType, v: Values) => string,
	clean: Clean,
	written: Written,
	counts: Counts,
	pictures: boolean,
	area: SaveOptions['area']
) {
	const cols = (table: TableName, alias: string) =>
		columnsOf(table)
			.names.map((c) => `${alias}.${c}`)
			.join(', ');
	const next = db.prepare(
		`SELECT s.id, s.in_library, s.cover_entry, s.cover_picture, ${rule.marked} AS hidden, ${cols('series', 's')}
		FROM series s JOIN roots r ON r.id = s.root_id
		WHERE s.id > ? AND ${rule.series} ORDER BY s.id LIMIT 1`
	);
	const tags = db.prepare(
		`SELECT t.namespace, t.value FROM series_tags st JOIN tags t ON t.id = st.tag_id
		WHERE st.series_id = ? ORDER BY t.namespace, t.value`
	);
	const shelves = db
		.prepare(
			// From the few shelves to the series: the other way has no index.
			`SELECT c.name FROM collections c CROSS JOIN collection_series cs
			ON cs.collection_id = c.id AND cs.series_id = ? ORDER BY c.position, c.id`
		)
		.pluck();
	const order = (c: Child) => (c.unique ? ` ORDER BY ${c.unique.join(', ')}` : '');
	const children = SERIES_CHILDREN.map((c) => ({
		...c,
		read: db.prepare(
			`SELECT ${columnsOf(c.table).sql} FROM ${c.table} WHERE series_id = ?
			${c.table === 'tmdb_link_searches' ? 'AND decision IS NOT NULL' : ''}${order(c)}`
		)
	}));
	const entries = db.prepare(
		`SELECT e.id, e.edition_of, e.cover_picture, ${cols('entries', 'e')} FROM entries e WHERE e.series_id = ? ORDER BY e.id`
	);
	const ofEntries = `(SELECT id FROM entries WHERE series_id = ?)`;
	const entryTags = db.prepare(
		`SELECT et.entry_id, t.namespace, t.value FROM entry_tags et JOIN tags t ON t.id = et.tag_id
		WHERE et.entry_id IN ${ofEntries} ORDER BY et.entry_id, t.namespace, t.value`
	);
	const entryChildren = ENTRY_CHILDREN.map((c) => ({
		...c,
		read: db.prepare(
			`SELECT entry_id, ${columnsOf(c.table).sql} FROM ${c.table}
			WHERE entry_id IN ${ofEntries}${order(c) || ' ORDER BY entry_id'}`
		)
	}));
	const events = db.prepare(
		`SELECT entry_id, ${columnsOf('reading_events').sql} FROM reading_events
		WHERE series_id = ? ORDER BY id`
	);
	const highlights = db.prepare(
		`${highlightSelect} WHERE h.series_id = ? AND ${rule.highlight} ORDER BY h.id`
	);

	/** Rows by their entry's id. */
	const byEntry = (rows: Row[]) => Map.groupBy(rows, (r) => r.entry_id as number);

	return (after: number): { id: number; lines: Line[] } | null => {
		const s = next.get(after) as Row | undefined;
		if (!s) return null;
		const id = s.id as number;
		const key = s.origin_key as string | null;
		if (key !== null && written.keys.has(key)) return { id, lines: [] };
		if (key !== null) written.keys.add(key);
		const cleaned = keyField.mend(key, clean);
		const originKey = cleaned !== null && !written.cleanKeys.has(cleaned) ? cleaned : null;
		if (originKey !== null) written.cleanKeys.add(originKey);

		const browsed = s.in_library === 0;
		const n = written.series.size + 1;
		written.series.set(id, n);
		const isBook = kindFacts(s.kind as Kind).grouping === 'books';
		const own = tags.all(id) as Row[];
		const on = shelves.all(id) as string[];
		for (const name of on)
			if (!written.shelves.has(noCase(name))) written.shelves.set(noCase(name), name);

		const rows = entries.all(id) as Row[];
		const at = new Map(rows.map((e, i) => [e.id as number, i + 1]));
		const entryTagged = entryTags.all(id) as Row[];
		const taggedOf = byEntry(entryTagged);
		if (!browsed)
			for (const t of [...own, ...entryTagged]) written.people.add(person(t.namespace, t.value));
		const childrenOf = entryChildren.map((c) => ({ ...c, rows: byEntry(c.read.all(id) as Row[]) }));

		const cover = coverOf(s, pictures);
		const lines: Line[] = [
			{
				pictures: cover.pictures,
				line: line('series', {
					...named(cover.row),
					coverPicture: cover.coverPicture,
					originKey,
					hidden: s.hidden,
					browsed,
					coverEntry: at.get(s.cover_entry as number),
					tags: own,
					shelves: on,
					...Object.fromEntries(
						children.map((c) => {
							const got = childRows(c, c.read.all(id) as Row[], clean);
							return [c.as, c.most ? got : got[0]];
						})
					)
				})
			}
		];
		if (browsed) counts.browsed++;
		else counts.series++;
		if (s.hidden === 1 && !browsed) counts.hidden++;

		for (const e of rows) {
			const entryId = e.id as number;
			if (isBook) written.books.set(entryId, [n, at.get(entryId)!]);
			counts.entries++;
			const cover = coverOf(e, pictures);
			lines.push({
				pictures: cover.pictures,
				line: line('entry', {
					...named(cover.row),
					coverPicture: cover.coverPicture,
					editionOf: e.edition_of === e.id ? null : at.get(e.edition_of as number),
					tags: taggedOf.get(entryId) ?? [],
					...Object.fromEntries(
						childrenOf.map((c) => {
							const got = childRows(c, c.rows.get(entryId) ?? [], clean);
							return [c.as, c.most ? got : got[0]];
						})
					)
				})
			});
		}
		for (const e of events.all(id) as Row[]) {
			counts.events++;
			lines.push({ line: line('event', { ...named(e), entry: at.get(e.entry_id as number) }) });
		}
		for (const h of highlights.all(id) as Row[]) {
			written.highlights.add(h.id as number);
			counts.highlights++;
			lines.push({
				line: line('highlight', { ...named(h), entry: at.get(h.entry_id as number) }),
				pictures: picturesOf(h, area)
			});
		}
		return { id, lines };
	};
}

const highlightSelect = `SELECT h.id, h.entry_id, h.hidden, h.copy_path, h.still_path,
	${columnsOf('highlights')
		.names.map((c) => `h.${c}`)
		.join(', ')} FROM highlights h`;

/** Highlights of series that are gone, some at a time, by what they say of themselves. */
function orphanReader(
	db: Database.Database,
	rule: Rule,
	line: (t: RecordType, v: Values) => string,
	written: Written,
	counts: Counts,
	area: SaveOptions['area']
) {
	const some = db.prepare(
		`${highlightSelect} WHERE h.id > ? AND ${rule.highlight}
			AND (h.series_id IS NULL OR h.series_id NOT IN (SELECT id FROM series)) ORDER BY h.id LIMIT 100`
	);
	return (after: number): { last: number; lines: Line[] } | null => {
		const rows = some.all(after) as Row[];
		if (rows.length === 0) return null;
		const lines: Line[] = [];
		for (const h of rows) {
			// Its series was there, and written, and deleted since.
			if (written.highlights.has(h.id as number)) continue;
			counts.highlights++;
			lines.push({ line: line('orphan', named(h)), pictures: picturesOf(h, area) });
		}
		return { last: rows.at(-1)!.id as number, lines };
	};
}

/**
 * The files a highlight has, by its kind: a page's copy, a clip's and its
 * still, the still typed by its name, as a tab keeps a PNG one as `.png`.
 */
function picturesOf(h: Row, area: SaveOptions['area']): Picture[] {
	const out: Picture[] = [];
	if (h.copy_path !== '' && h.kind !== 'quote')
		out.push({
			what: 'copy',
			type: h.kind === 'clip' ? 'mkv' : 'webp',
			path: copyFile(h.copy_path as string, area)
		});
	if (h.still_path !== '' && h.kind === 'clip')
		out.push({
			what: 'still',
			type: pictureType(h.still_path as string),
			path: copyFile(h.still_path as string, area)
		});
	return out;
}

/**
 * A clip's copy's subtitle sidecars, the tab's: found by name beside it
 * (`clipSidecars`), its folder listed once a save, not once a clip, since a
 * library can hold thousands. Listed again for a copy kept since, once.
 *
 * One the file's bounds can't say (a language past 35 characters, a 100th of
 * one language) is counted missing, never written, as the name the reader
 * made of it would be another's. So is one the reader would name as another
 * that is going, in one case (`sidecarKey`, the check's own key): `EN` beside
 * `en`, ` en`, a number written `01`, or one under 1, which the file mends to
 * 1. The check refuses a file that holds two such, whole. Of two that would be
 * one, the one whose name is already the lane's for it goes, so a hand-placed
 * name never takes the place of the lane's own; past that, the lane's order.
 */
function sidecarLister() {
	const folders = new Map<string, Folder>();
	const list = (dir: string): Folder => {
		try {
			return folderOf(readdirSync(dir));
		} catch {
			return new Map();
		}
	};
	return (copy: string, counts: Counts): Picture[] => {
		const dir = dirname(copy);
		const name = copy.slice(dir.length + 1);
		let folder = folders.get(dir);
		if (!folder || !folder.get(name.split('.')[0])?.includes(name)) {
			folder = list(dir);
			folders.set(dir, folder);
		}
		const found = clipSidecars(name, folder);
		const fits = ({ lang, k }: { lang: string; k: number }) =>
			lang.length <= 35 && k >= 1 && k <= 99;
		const ownName = (s: (typeof found)[number]) => s.name === subtitleSidecar(name, s.lang, s.k);
		// Which of each name goes, decided before any is written, so the file keeps the lane's order.
		const going = new Map<string, (typeof found)[number]>();
		for (const s of found) {
			if (!fits(s)) continue;
			const key = sidecarKey(s.lang, s.k);
			const held = going.get(key);
			if (!held || (!ownName(held) && ownName(s))) going.set(key, s);
		}
		return found.flatMap((s): Picture[] => {
			if (!fits(s) || going.get(sidecarKey(s.lang, s.k)) !== s) {
				counts.missingPictures++;
				return [];
			}
			return [{ what: 'subtitle', type: 'vtt', path: join(dir, s.name), lang: s.lang, k: s.k }];
		});
	};
}

/**
 * One picture, read a piece at a time. One that isn't there is counted and
 * passed over: the highlight goes in without it. Whether it went whole.
 */
async function* pictureItems(
	p: Picture,
	counts: Counts,
	line: (t: RecordType, v: Values) => string
): AsyncGenerator<Item, boolean> {
	let handle;
	let size = 0;
	try {
		handle = await open(p.path);
		size = (await handle.stat()).size;
	} catch {
		// Not there any more, or never readable.
	}
	try {
		if (
			!handle ||
			size === 0 ||
			size > (p.what === 'cover' ? LIMITS.coverBytes : LIMITS.pictureBytes)
		) {
			counts.missingPictures++;
			return false;
		}
		yield { line: line('picture', { what: p.what, type: p.type, lang: p.lang, k: p.k }) };
		const buffer = new Uint8Array(Math.min(PICTURE_READ, size));
		let at = 0;
		while (at < size) {
			const want = Math.min(buffer.length, size - at);
			const { bytesRead } = await handle.read(buffer, 0, want, at);
			if (bytesRead === 0) break;
			at += bytesRead;
			yield { bytes: buffer.subarray(0, bytesRead) };
		}
		const whole = at === size && (await handle.stat().catch(() => null))?.size === size;
		if (whole) {
			counts.pictures++;
			counts.pictureBytes += at;
		} else counts.missingPictures++;
		yield { line: line('picture-end', { bytes: at, whole: whole ? 1 : 0 }) };
		return whole;
	} finally {
		await handle?.close();
	}
}

/** Everything that stands apart from any one series, in one step. */
function restOf(
	db: Database.Database,
	rule: Rule,
	line: (t: RecordType, v: Values) => string,
	written: Written,
	counts: Counts,
	pictures: boolean
): Line[] {
	const out: Line[] = [];
	const put = (t: RecordType, v: Values, counted?: keyof Counts, pictures?: Picture[]) => {
		out.push({ line: line(t, v), pictures });
		if (counted) counts[counted]++;
	};
	const all = (sql: string, ...args: unknown[]) => db.prepare(sql).all(...args) as Row[];

	// Shelves, in the sidebar's order: the position itself would show a gap.
	const asked = new Map(written.shelves);
	for (const c of all(
		`SELECT c.name, (SELECT COUNT(*) FROM collection_series cs WHERE cs.collection_id = c.id) AS held
		FROM collections c ORDER BY c.position, c.id`
	)) {
		const k = noCase(c.name as string);
		if (asked.delete(k) || rule.standsFor(c.held as number, 0)) put('shelf', c, 'shelves');
	}
	// Renamed or deleted since a series named it: the series still does.
	for (const name of asked.values()) put('shelf', { name }, 'shelves');

	// Works, with the parts that were written and still show, numbered afresh.
	const workAt = new Map<number, number>();
	const parts = db.prepare(
		`SELECT s.id FROM work_series ws JOIN series s ON s.id = ws.series_id JOIN roots r ON r.id = s.root_id
		WHERE ws.work_id = ? AND ${rule.series} ORDER BY ws.position, ws.series_id`
	);
	for (const w of all(
		`SELECT id, cover_picture, cover_part, ${columnsOf('works').sql} FROM works WHERE reserve_at IS NULL ORDER BY id`
	)) {
		const series = (parts.all(w.id) as { id: number }[]).flatMap(
			(p) => written.series.get(p.id) ?? []
		);
		if (series.length < 2) continue;
		// A cover taken from a part that isn't in the file is none here: it was that part's.
		const part = w.cover_part === null ? null : (written.series.get(w.cover_part as number) ?? 0);
		const cover = coverOf(w, pictures && part !== 0);
		put(
			'work',
			{
				...named(cover.row),
				series,
				coverPicture: cover.coverPicture,
				coverPart: cover.coverPicture === 1 ? part : null
			},
			'works',
			cover.pictures
		);
		workAt.set(w.created_at as number, counts.works);
	}

	for (const p of all(
		`SELECT ${columnsOf('person_favourites').sql} FROM person_favourites ORDER BY added_at, namespace, value`
	))
		if (rule.mode === 'all' || written.people.has(person(p.namespace, p.value)))
			put('person', named(p), 'people');

	// Answers the reader gave about several series, only with every one here.
	const groups = all(`SELECT series_ids, dismissed_at FROM suggestion_dismissals`).flatMap((d) => {
		const ids = String(d.series_ids).split(',').map(Number);
		const series = ids.flatMap((id) => written.series.get(id) ?? []).sort((a, b) => a - b);
		return series.length === ids.length && series.length > 0 ? [{ ...named(d), series }] : [];
	});
	groups.sort((a, b) => (a.series.join() < b.series.join() ? -1 : 1));
	for (const g of groups) put('not-a-group', g);

	const offers = all(`SELECT series_ids, dismissed_at FROM work_dismissals`).flatMap((d) => {
		// `work:<the Work's moment>:<series id>` (works.ts, `workDismissalKey`).
		const m = /^work:(\d+):(\d+)$/.exec(String(d.series_ids));
		const work = m && workAt.get(Number(m[1]));
		const series = m && written.series.get(Number(m[2]));
		return work && series ? [{ ...named(d), work, series }] : [];
	});
	offers.sort((a, b) => a.work - b.work || a.series - b.series);
	for (const o of offers) put('not-a-part', o);

	// One not carried out yet would be carried out in the library that opens the file.
	const settled = all(
		`SELECT pair, ${columnsOf('dupe_decisions').sql} FROM dupe_decisions WHERE applied_at IS NOT NULL`
	).flatMap((d) => {
		const [a, b] = String(d.pair)
			.split(',')
			.map((id) => written.books.get(Number(id)));
		return a && b ? [{ ...named(d), a, b }] : [];
	});
	settled.sort((x, y) => x.a[0] - y.a[0] || x.a[1] - y.a[1] || x.b[0] - y.b[0] || x.b[1] - y.b[1]);
	for (const d of settled) put('settled', d);

	putSources(db, rule, put);

	const values: Record<string, string> = {};
	let last = {};
	for (const { key, value } of all(`SELECT key, value FROM settings ORDER BY key`) as {
		key: string;
		value: string;
	}[]) {
		if (settingFits(key, value)) values[key] = value;
		if (key === LAST_CHOICE) last = lastOf(value, written);
	}
	put('settings', { values, last });

	// Servers of the reader's own, and cloud storage: by whose series are here.
	const fromPlace = all(
		`SELECT s.origin_key, s.path, ${rule.series} AS going
		FROM series s JOIN roots r ON r.id = s.root_id
		WHERE s.in_library = 1 AND (s.origin_key LIKE 'opds:%' OR s.path != '')`
	);
	const uses = new Map<string, { n: number; going: number }>();
	const use = (place: string, going: unknown) => {
		const u = uses.get(place) ?? { n: 0, going: 0 };
		uses.set(place, { n: u.n + 1, going: u.going + (going === 1 ? 1 : 0) });
	};
	for (const s of fromPlace) {
		const feed = feedOfKey(String(s.origin_key ?? ''))?.feed;
		const server = feed ? serverFor(feed, db) : null;
		if (server) use(`server ${server.id}`, s.going);
		const service = SERVICES.find((c) => isUnder(String(s.path), rootOf(c)));
		if (service) use(`cloud ${service}`, s.going);
	}
	const stands = (place: string) => {
		const u = uses.get(place) ?? { n: 0, going: 0 };
		return rule.standsFor(u.n, u.going);
	};
	for (const s of all(
		`SELECT id, ${columnsOf('opds_servers').sql} FROM opds_servers ORDER BY added_at, id`
	))
		if (stands(`server ${String(s.id)}`))
			put('server', { ...named(s), catalog: bare(s.catalog) }, 'servers');
	for (const t of all(
		`SELECT ${columnsOf('tracker_accounts').sql} FROM tracker_accounts ORDER BY service`
	))
		put('tracker', named(t), 'trackers');
	for (const c of all(`SELECT service FROM cloud_source ORDER BY service`))
		if (stands(`cloud ${String(c.service)}`)) put('cloud', named(c), 'clouds');
	return out;
}

/**
 * The last choice on any anime, without which one it was made on, and not at
 * all when that one isn't here. One that names none (a library opened from a
 * file, and choices.ts' own 0) says nothing of any.
 */
function lastOf(value: string, written: Written) {
	let v: unknown;
	try {
		v = JSON.parse(value);
	} catch {
		return {};
	}
	if (typeof v !== 'object' || v === null) return {};
	return lastChoice(
		Object.fromEntries(
			Object.entries(v).filter(([, c]) => {
				const on = (c as { seriesId?: number } | null)?.seriesId;
				return !on || written.series.has(on);
			})
		)
	);
}

/** Repositories, extensions, plugins, and what was set on each source. */
function putSources(
	db: Database.Database,
	rule: Rule,
	put: (t: RecordType, v: Values, counted?: keyof Counts) => void
): void {
	const all = (sql: string) => db.prepare(sql).all() as Row[];
	const clean = cleanOf(db);
	const shown = rule.sources(db);
	const sources = all(
		`SELECT pkg AS extension, ${columnsOf('engine_sources').sql} FROM engine_sources ORDER BY id`
	);
	const extensions = all(
		`SELECT repo_id, ${columnsOf('engine_extensions').sql} FROM engine_extensions ORDER BY pkg`
	);
	const plugins = all(
		`SELECT repo_id, ${columnsOf('novel_plugins').sql} FROM novel_plugins ORDER BY id`
	);
	const shownSources = sources.filter((s) => shown(s.id as string, true));
	const withShown = new Set(shownSources.map((s) => s.extension));
	const withAny = new Set(sources.map((s) => s.extension));
	// One with no sources at all failed to load, and EXTENSIONS lists it (`installedView`).
	const extensionsIn = extensions.filter((e) => withShown.has(e.pkg) || !withAny.has(e.pkg));
	const pluginsIn = plugins.filter((p) => shown(`ln:${String(p.id)}`, true));

	/** A family's repositories, each in unless everything installed from it was left out. */
	const repositories = (
		t: RecordType,
		table: TableName,
		installed: Row[],
		going: Row[],
		address: string
	) => {
		const at = new Map<number, number>();
		/** Two whose addresses differed only in a key are one here. */
		const byAddress = new Map<string, number>();
		for (const r of all(`SELECT id, ${columnsOf(table).sql} FROM ${table} ORDER BY added_at, id`)) {
			const from = (rows: Row[]) => rows.filter((e) => e.repo_id === r.id).length;
			if (!rule.standsFor(from(installed), from(going))) continue;
			const plain = web.mend(bare(r[address]), clean);
			if (plain === '') continue;
			if (!byAddress.has(plain)) {
				byAddress.set(plain, byAddress.size + 1);
				put(t, { ...named(r), [address]: plain }, 'repositories');
			}
			at.set(r.id as number, byAddress.get(plain)!);
		}
		return at;
	};
	const repos = repositories('repository', 'engine_repos', extensions, extensionsIn, 'base');
	const pluginRepos = repositories('plugin-repository', 'novel_repos', plugins, pluginsIn, 'url');

	for (const e of extensionsIn)
		put('extension', { ...named(e), repo: repos.get(e.repo_id as number) }, 'extensions');
	for (const p of pluginsIn)
		put('plugin', { ...named(p), repo: pluginRepos.get(p.repo_id as number) }, 'plugins');

	// Each source's own rows of `settings`, on its record and nowhere else.
	const records = new Map<string, Values>(shownSources.map((s) => [s.id as string, { ...s }]));
	for (const { key, value } of all(
		`SELECT key, value FROM settings WHERE key LIKE 'source.%' ORDER BY key`
	) as { key: string; value: string }[]) {
		const is = SOURCE_SWITCHES.find((s) => key.startsWith(s.prefix));
		if (!is || (is.telling && !rule.tells)) continue;
		const id = key.slice(is.prefix.length);
		const installed = records.has(id) || pluginsIn.some((p) => `ln:${String(p.id)}` === id);
		if (!isSourceId(id) || !(records.has(id) || shown(id, installed))) continue;
		const record = records.get(id) ?? { id };
		record[is.as] = is.as === 'serves' ? value : value === '1';
		records.set(id, record);
	}
	for (const s of [...records.values()].sort((a, b) => (String(a.id) < String(b.id) ? -1 : 1)))
		if (isSourceId(String(s.id))) put('source', s, 'sources');
}

/** What a save would hold, for the screen before it (board C2). */
export type Holds = {
	series: number;
	/** Of those, hidden: 0 with `shown`. */
	hidden: number;
	chaptersRead: number;
	/** Every chapter, read or not: with `readings`, what the file's size is made of. */
	entries: number;
	readings: number;
	shelves: number;
	highlights: number;
	/** `bytes` is all of them: the pictures chosen as covers too. */
	pictures: { pages: number; clips: number; covers: number; bytes: number };
};

/** Asked of the same rule as the file. Quick: a few counts, nothing written or read from disk. */
export function whatGoesIn(db: Database.Database, mode: Mode): Holds {
	const rule = goesIn(mode);
	const one = (sql: string) => db.prepare(sql).get() as Record<string, number>;
	const from = `FROM series s JOIN roots r ON r.id = s.root_id`;
	const s = one(
		`SELECT COUNT(*) AS n, COALESCE(SUM(${rule.marked}), 0) AS hidden ${from}
		WHERE s.in_library = 1 AND ${rule.series}`
	);
	const read = one(
		`SELECT COUNT(*) AS entries, COALESCE(SUM(s.in_library = 1 AND e.shadowed = 0 AND e.read_at IS NOT NULL), 0) AS n
		${from} JOIN entries e ON e.series_id = s.id WHERE ${rule.series}`
	);
	const log = one(
		`SELECT COUNT(*) AS n ${from} JOIN reading_events re ON re.series_id = s.id WHERE ${rule.series}`
	);
	const shelves = db
		.prepare(
			`SELECT COUNT(cs.series_id) AS held, COALESCE(SUM(${rule.series}), 0) AS going
			FROM collections c LEFT JOIN collection_series cs ON cs.collection_id = c.id
			LEFT JOIN series s ON s.id = cs.series_id LEFT JOIN roots r ON r.id = s.root_id GROUP BY c.id`
		)
		.all() as { held: number; going: number }[];
	const highlights = one(
		`SELECT COUNT(*) AS n, COALESCE(SUM(h.kind = 'page' AND h.copy_path != ''), 0) AS pages,
			COALESCE(SUM(h.kind = 'clip' AND h.copy_path != ''), 0) AS clips,
			COALESCE(SUM(h.copy_bytes), 0) AS bytes
		FROM highlights h LEFT JOIN series s ON s.id = h.series_id LEFT JOIN roots r ON r.id = s.root_id
		WHERE ${rule.highlight} AND (s.id IS NULL OR ${rule.series})`
	);
	// Each as often as it goes in: two series that share one each have it after them.
	const covers = (
		db
			.prepare(
				`SELECT s.cover_picture ${from} WHERE ${rule.series} AND s.cover_picture != ''
				UNION ALL SELECT e.cover_picture ${from} JOIN entries e ON e.series_id = s.id
				WHERE ${rule.series} AND e.cover_picture != ''
				UNION ALL SELECT w.cover_picture FROM works w WHERE w.cover_picture != '' AND w.reserve_at IS NULL
					AND (SELECT COUNT(*) ${from} JOIN work_series ws ON ws.series_id = s.id WHERE ws.work_id = w.id AND ${rule.series}) > 1
					AND (w.cover_part IS NULL OR EXISTS (SELECT 1 ${from} WHERE s.id = w.cover_part AND ${rule.series}))`
			)
			.pluck()
			.all() as string[]
	).flatMap((name) => (hasPicture(name) ? statSync(join(coverPicturesArea(), name)).size : []));
	return {
		series: s.n,
		hidden: s.hidden,
		chaptersRead: read.n,
		entries: read.entries,
		readings: log.n,
		shelves: shelves.filter((c) => rule.standsFor(c.held, c.going)).length,
		highlights: highlights.n,
		pictures: {
			pages: highlights.pages,
			clips: highlights.clips,
			covers: covers.length,
			bytes: covers.reduce((n, size) => n + size, highlights.bytes)
		}
	};
}
