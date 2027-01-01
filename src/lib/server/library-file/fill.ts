import type Database from 'better-sqlite3';
import { noCase, type Checked } from '../../library-file/check.ts';
import { isJson, type Values } from '../../library-file/fields.ts';
import type { LibraryFile } from '../../library-file/read.ts';
import {
	ENTRY_CHILDREN,
	SERIES_CHILDREN,
	type Child,
	type Counts,
	type LibraryRecord,
	type Manifest
} from '../../library-file/records.ts';
import { LAST_CHOICE, SOURCE_SWITCHES, type LastChoice } from '../../library-file/settings.ts';
import { camel, columnsOf, type TableName } from '../../library-file/tables.ts';
import { pairKey } from '../../library/dupes.ts';
import { adoptPicture } from '../series-covers.ts';

/**
 * Fills a database from a library file: the second pass
 * (doc/LIBRARY-FILE.md, "Opening"). The caller gives the database, climbed and
 * with no library in it, never the app's own: where it lives and how it takes
 * the library's place is the caller's. If this throws, that database is left
 * half full, and is the caller's to throw away.
 */

/** Takes one picture's bytes as they come. */
export type PictureWriter = {
	write(bytes: Uint8Array): void | Promise<void>;
	/** The whole of it came: its place, as `highlights.copy_path` names one. */
	end(): string | Promise<string>;
	/** It isn't the picture (its file changed while it was saved), or the file was refused. */
	abort(): void | Promise<void>;
};
/**
 * Where pictures go. `highlight` is the new row's id, which names the file;
 * nothing from the file does. A clip's `subtitle` goes beside its copy, named
 * from it, its language and its number (`subtitleSidecar`), and no row names it.
 */
export type PictureSink = (picture: {
	highlight: number;
	what: 'copy' | 'still' | 'subtitle';
	type: 'webp' | 'mkv' | 'png' | 'vtt';
	/** A subtitle's language, as the file says it: its name is made safe of it. */
	lang?: string;
	/** A subtitle's number among its language's: 1 for the first. */
	k?: number;
}) => PictureWriter | Promise<PictureWriter>;
/**
 * Keeps a chosen cover, given whole, and answers its name, made of its content;
 * null for bytes that are no picture, whose series then has the automatic cover.
 */
export type CoverKeeper = (bytes: Uint8Array) => Promise<string | null>;

/** What a series is filed under: its root's name and folder on this install. */
export type RootFor = (series: { originKey: string | null; kind: string }) => {
	name: string;
	path: string;
};

/**
 * What the file names that isn't written, because it isn't here: an extension
 * without its APK, a plugin without its file, a server, a tracker or a cloud
 * without its sign-in. The caller offers each (board C6, LEFT TO DO HERE).
 */
export type LeftToDo = {
	extensions: Values[];
	plugins: Values[];
	/** Every source the file says something of, its switches included; those are written. */
	sources: Values[];
	servers: Values[];
	trackers: Values[];
	clouds: Values[];
};

export type Filled = { manifest: Manifest; counts: Counts; left: LeftToDo };

/** How much goes in one transaction: enough series that commits don't count, little enough to hold. */
const BATCH_RECORDS = 2_000;
const BATCH_CHARACTERS = 4 * 1024 * 1024;

export async function fillLibrary(
	db: Database.Database,
	file: Pick<LibraryFile, 'records'>,
	opts: {
		rootFor: RootFor;
		pictures?: PictureSink | null;
		/** Where chosen covers go; their own folder unless it is said. With no `pictures`, they stay in the file too. */
		covers?: CoverKeeper;
	}
): Promise<Filled> {
	if (db.prepare(`SELECT 1 FROM series LIMIT 1`).get())
		throw new Error('library file: this database has a library in it already');
	const left: LeftToDo = {
		extensions: [],
		plugins: [],
		sources: [],
		servers: [],
		trackers: [],
		clouds: []
	};
	const apply = applier(db, opts.rootFor, left);

	let batch: LibraryRecord[] = [];
	let size = 0;
	const flush = () => {
		if (batch.length > 0) db.transaction(() => batch.forEach(apply.record)).immediate();
		batch = [];
		size = 0;
	};
	let picture: {
		to: PictureWriter;
		kept: (path: string, bytes: number) => void;
	} | null = null;
	/** The last highlight whose copy came whole: a subtitle goes only beside one that did. */
	let copied = 0;
	const all = file.records();
	try {
		for (;;) {
			const { done, value } = await all.next();
			if (done) {
				flush();
				return { ...value, left };
			}
			const item: Checked = value;
			if ('bytes' in item) {
				await picture?.to.write(item.bytes);
				continue;
			}
			if (item.t === 'picture') {
				if (!opts.pictures) continue;
				const what = item.v.what as 'copy' | 'still' | 'cover' | 'subtitle';
				if (what === 'cover') {
					const on = apply.covered()!;
					picture = {
						to: whole(opts.covers ?? adoptPicture),
						kept: (name) => apply.chosen(on, name)
					};
					continue;
				}
				const highlight = apply.highlights();
				if (what === 'subtitle') {
					// Its copy was let go: beside nothing, no row would ever name it. Its bytes pass.
					if (copied !== highlight) continue;
					picture = {
						to: await opts.pictures({
							highlight,
							what,
							type: 'vtt',
							lang: item.v.lang as string,
							k: item.v.k as number
						}),
						// Found by its name beside the copy: no column says it.
						kept: () => {}
					};
					continue;
				}
				picture = {
					to: await opts.pictures({ highlight, what, type: item.v.type as 'webp' | 'mkv' | 'png' }),
					kept: (path, bytes) => {
						apply.kept(highlight, what, path, bytes);
						if (what === 'copy') copied = highlight;
					}
				};
				continue;
			}
			if (item.t === 'picture-end') {
				const was = picture;
				picture = null;
				if (!was) continue;
				if (!item.v.whole) {
					await was.to.abort();
					continue;
				}
				const path = await was.to.end();
				flush();
				was.kept(path, item.v.bytes as number);
				continue;
			}
			apply.seen(item);
			batch.push(item);
			size += item.size;
			if (batch.length >= BATCH_RECORDS || size >= BATCH_CHARACTERS) flush();
		}
	} finally {
		await picture?.to.abort();
		await all.return(undefined as never);
	}
}

/** A cover's bytes, held until they are all there: its name is theirs, and it is looked at before it is kept. */
function whole(keep: CoverKeeper): PictureWriter {
	const parts: Uint8Array[] = [];
	return {
		write: (bytes) => void parts.push(bytes.slice()),
		end: async () => (await keep(Buffer.concat(parts))) ?? '',
		abort: () => {}
	};
}

const sql = (v: unknown) => (typeof v === 'boolean' ? (v ? 1 : 0) : (v ?? null));

/**
 * Writes the records, in order. The database has no library in it, so each row's
 * id is its number in the file: series n is id n. Highlights' ids go on from the
 * last one ever given, which is never given twice (doc/HIGHLIGHTS.md).
 */
function applier(db: Database.Database, rootFor: RootFor, left: LeftToDo) {
	/** An insert of a table's columns that are in, and `extra` ones the records name their own way. */
	const into = (table: TableName, extra: string[] = [], or = '') => {
		const { names, shape } = columnsOf(table);
		const put = db.prepare(
			`INSERT ${or} INTO ${table} (${[...extra, ...names].join(', ')})
			VALUES (${[...extra, ...names].map(() => '?').join(', ')})`
		);
		return (v: Values, ...own: unknown[]) =>
			put.run(
				...own.map(sql),
				...names.map((n) => {
					const value = v[camel(n)];
					return isJson(shape[camel(n)]) && value !== null ? JSON.stringify(value) : sql(value);
				})
			);
	};
	const children = (list: readonly Child[], owner: string) =>
		list.map((c) => ({ ...c, put: into(c.table, [owner]) }));
	const ofSeries = children(SERIES_CHILDREN, 'series_id');
	const ofEntry = children(ENTRY_CHILDREN, 'entry_id');
	const putChildren = (list: typeof ofSeries, v: Values, id: number) => {
		for (const c of list) {
			const rows = c.most ? (v[c.as] as Values[]) : v[c.as] ? [v[c.as] as Values] : [];
			for (const r of rows) c.put(r, id);
		}
	};

	/** With its picture not here yet, or never: what it was stays out until it is (`chosen`). */
	const plain = (v: Values): Values =>
		v.coverPicture === true
			? { ...v, coverPage: null, coverCut: null, coverFrom: '', coverSetAt: null }
			: v;
	const choose = {
		series: db.prepare(
			`UPDATE series SET cover_picture = ?, cover_cut = ?, cover_from = ?, cover_set_at = ? WHERE id = ?`
		),
		entries: db.prepare(
			`UPDATE entries SET cover_picture = ?, cover_cut = ?, cover_from = ?, cover_set_at = ? WHERE id = ?`
		),
		works: db.prepare(
			`UPDATE works SET cover_picture = ?, cover_cut = ?, cover_from = ?, cover_set_at = ? WHERE id = ?`
		)
	};
	const coverPart = db.prepare(`UPDATE works SET cover_part = ? WHERE id = ?`);

	const putSeries = into('series', ['id', 'root_id', 'hidden', 'in_library']);
	// Nothing of it is on this disk, whatever the column's default says.
	const putEntry = into('entries', ['id', 'series_id', 'available']);
	const putEvent = into('reading_events', ['series_id', 'entry_id']);
	const putHighlight = into('highlights', ['id', 'series_id', 'entry_id', 'hidden']);
	const putWork = into('works');
	const putPerson = into('person_favourites');
	const putRepo = into('engine_repos');
	const putPluginRepo = into('novel_repos');
	const part = db.prepare(
		`INSERT INTO work_series (work_id, series_id, position) VALUES (?, ?, ?)`
	);
	const coverEntry = db.prepare(`UPDATE series SET cover_entry = ? WHERE id = ?`);
	const editionOf = db.prepare(`UPDATE entries SET edition_of = ? WHERE id = ?`);
	const putShelf = db.prepare(`INSERT INTO collections (name, position) VALUES (?, ?)`);
	const nameShelf = db.prepare(`UPDATE collections SET name = ?, position = ? WHERE id = ?`);
	const onShelf = db.prepare(
		`INSERT OR IGNORE INTO collection_series (collection_id, series_id) VALUES (?, ?)`
	);
	const findTag = db.prepare(`SELECT id FROM tags WHERE namespace = ? AND value = ?`);
	const putTag = db.prepare(`INSERT INTO tags (namespace, value) VALUES (?, ?)`);
	const tagSeries = db.prepare(
		`INSERT OR IGNORE INTO series_tags (series_id, tag_id) VALUES (?, ?)`
	);
	const tagEntry = db.prepare(`INSERT OR IGNORE INTO entry_tags (entry_id, tag_id) VALUES (?, ?)`);
	const putRoot = db.prepare(`INSERT INTO roots (name, path, hidden) VALUES (?, ?, 0)`);
	const findRoot = db.prepare(`SELECT id FROM roots WHERE path = ?`);
	const setting = db.prepare(
		`INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`
	);
	const keep = {
		copy: db.prepare(
			`UPDATE highlights SET copy_path = ?, copy_bytes = copy_bytes + ? WHERE id = ?`
		),
		still: db.prepare(`UPDATE highlights SET still_path = ? WHERE id = ?`)
	};

	let series = 0;
	let firstEntry = 0;
	let entries = 0;
	let marked = false;
	let shelves = 0;
	let works = 0;
	const entriesBefore: number[] = [];
	const shelfIds = new Map<string, number>();
	const workMoments: number[] = [];
	const tagIds = new Map<string, number>();
	const rootIds = new Map<string, number>();
	const lastHighlight = (
		db
			.prepare(
				`SELECT MAX(COALESCE((SELECT seq FROM sqlite_sequence WHERE name = 'highlights'), 0),
					COALESCE((SELECT MAX(id) FROM highlights), 0)) AS id`
			)
			.get() as { id: number }
	).id;
	let highlightsWritten = lastHighlight;
	/** Highlights passed by, written or still in the batch: the next picture's is this one's. */
	let highlightsSeen = lastHighlight;
	let seriesSeen = 0;
	let entriesSeen = 0;
	let worksSeen = 0;
	let on: { table: 'series' | 'entries' | 'works'; id: number; v: Values } | null = null;

	const rootId = (v: Values): number => {
		const root = rootFor({ originKey: v.originKey as string | null, kind: v.kind as string });
		const known =
			rootIds.get(root.path) ?? (findRoot.get(root.path) as { id: number } | undefined)?.id;
		const id = known ?? Number(putRoot.run(root.name, root.path).lastInsertRowid);
		rootIds.set(root.path, id);
		return id;
	};
	const shelfId = (name: string): number => {
		const k = noCase(name);
		const id = shelfIds.get(k) ?? Number(putShelf.run(name, 0).lastInsertRowid);
		shelfIds.set(k, id);
		return id;
	};
	const tag = (put: Database.Statement, owner: number, tags: Values[]) => {
		for (const { namespace, value } of tags) {
			const k = JSON.stringify([namespace, value]);
			let id = tagIds.get(k);
			if (id === undefined) {
				id =
					(findTag.get(namespace, value) as { id: number } | undefined)?.id ??
					Number(putTag.run(namespace, value).lastInsertRowid);
				tagIds.set(k, id);
			}
			put.run(owner, id);
		}
	};
	const entryId = (n: unknown) => (typeof n === 'number' ? firstEntry + n : null);
	const bookId = ([s, e]: number[]) => entriesBefore[s - 1] + e;

	/** What points at an entry that may come after it, once the series' entries are in. */
	let later: (() => void)[] = [];
	const closeSeries = () => {
		for (const f of later) f();
		later = [];
	};

	function record({ t, v }: LibraryRecord): void {
		// Highlights come after their series' entries, and an orphan after every
		// series: a series that arrives with an orphan's key claims it
		// (`highlights_series_back`), which this one never was.
		if (t !== 'entry') closeSeries();
		if (t === 'series') {
			series++;
			firstEntry += entries;
			entries = 0;
			entriesBefore.push(firstEntry);
			marked = v.hidden === true;
			putSeries(plain(v), series, rootId(v), marked, v.browsed !== true);
			putChildren(ofSeries, v, series);
			tag(tagSeries, series, v.tags as Values[]);
			for (const name of v.shelves as string[]) onShelf.run(shelfId(name), series);
			const cover = v.coverEntry;
			const id = series;
			if (cover !== null && v.coverPicture !== true)
				later.push(() => coverEntry.run(entryId(cover), id));
		} else if (t === 'entry') {
			entries++;
			const id = firstEntry + entries;
			putEntry(plain(v), id, series, 0);
			putChildren(ofEntry, v, id);
			tag(tagEntry, id, v.tags as Values[]);
			const of = v.editionOf;
			if (of !== null) later.push(() => editionOf.run(entryId(of), id));
		} else if (t === 'event') putEvent(v, series, entryId(v.entry));
		else if (t === 'highlight')
			putHighlight(v, ++highlightsWritten, series, entryId(v.entry), marked || v.hidden === true);
		else if (t === 'orphan') putHighlight(v, ++highlightsWritten, null, null, v.hidden);
		else if (t === 'shelf') nameShelf.run(v.name, shelves++, shelfId(v.name as string));
		else if (t === 'work') {
			const id = Number(putWork(plain(v)).lastInsertRowid);
			works++;
			workMoments[works] = v.createdAt as number;
			(v.series as number[]).forEach((n, i) => part.run(id, n, i + 1));
		} else if (t === 'person') putPerson(v);
		else if (t === 'not-a-group')
			db.prepare(`INSERT INTO suggestion_dismissals (series_ids, dismissed_at) VALUES (?, ?)`).run(
				// books.ts' `setKey`: the ids in order.
				[...(v.series as number[])].sort((a, b) => a - b).join(','),
				v.dismissedAt
			);
		else if (t === 'not-a-part')
			db.prepare(
				`INSERT OR IGNORE INTO work_dismissals (series_ids, dismissed_at) VALUES (?, ?)`
			).run(`work:${workMoments[v.work as number]}:${String(v.series)}`, v.dismissedAt);
		else if (t === 'settled')
			db.prepare(
				`INSERT INTO dupe_decisions (pair, decision, at, applied_at) VALUES (?, ?, ?, ?)`
			).run(
				pairKey(bookId(v.a as number[]), bookId(v.b as number[])),
				v.decision,
				v.at,
				v.appliedAt
			);
		else if (t === 'settings') {
			for (const [key, value] of Object.entries(v.values as Record<string, string>))
				setting.run(key, value);
			// On no anime, as choices.ts writes one it can't name.
			const last = Object.entries(v.last as LastChoice).map(([what, c]) => [
				what,
				{ ...c, seriesId: 0 }
			]);
			if (last.length > 0) setting.run(LAST_CHOICE, JSON.stringify(Object.fromEntries(last)));
		} else if (t === 'repository') putRepo(v);
		else if (t === 'plugin-repository') putPluginRepo(v);
		else if (t === 'source') {
			for (const s of SOURCE_SWITCHES) {
				const value = v[s.as];
				if (value === true) setting.run(`${s.prefix}${String(v.id)}`, '1');
				else if (typeof value === 'string') setting.run(`${s.prefix}${String(v.id)}`, value);
			}
			left.sources.push(v);
		} else if (t === 'extension') left.extensions.push(v);
		else if (t === 'plugin') left.plugins.push(v);
		else if (t === 'server') left.servers.push(v);
		else if (t === 'tracker') left.trackers.push(v);
		else if (t === 'cloud') left.clouds.push(v);
	}

	return {
		record,
		/** A record passed on its way to a batch. */
		seen({ t, v }: LibraryRecord) {
			if (t === 'highlight' || t === 'orphan') highlightsSeen++;
			if (t === 'series') seriesSeen++;
			if (t === 'entry') entriesSeen++;
			if (t === 'work') worksSeen++;
			if (v.coverPicture !== true) return;
			if (t === 'series') on = { table: 'series', id: seriesSeen, v };
			if (t === 'entry') on = { table: 'entries', id: entriesSeen, v };
			if (t === 'work') on = { table: 'works', id: worksSeen, v };
		},
		/** The series, the entry or the Work the next cover is of. */
		covered: () => on,
		chosen({ table, id, v }: NonNullable<typeof on>, name: string) {
			if (name === '') return;
			choose[table].run(name, v.coverCut, v.coverFrom, v.coverSetAt, id);
			// A series' number in the file is its id here.
			if (table === 'works') coverPart.run(v.coverPart, id);
		},
		/** The id of the last highlight passed, written yet or not. */
		highlights: () => highlightsSeen,
		kept(id: number, what: 'copy' | 'still', path: string, bytes: number) {
			if (what === 'copy') keep.copy.run(path, bytes, id);
			else keep.still.run(path, id);
		}
	};
}
