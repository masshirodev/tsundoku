import type { Kind } from '../library/types.ts';
import { keyFamily, sourceOfKey } from '../library/downloads.ts';
import { kindUnit, type SourceFamily } from '../library/kinds.ts';
import type { MihonBackup, MihonCategory } from './mihon-backup.ts';
import { categoryEffect, planMihon } from './mihon-plan.ts';
import type { PlannedSeries } from './plan.ts';
import { bytes, clockWord, dateWords, foldFinds, num } from '../i18n/format.ts';

/**
 * IMPORT A BACKUP's preview (doc/IMPORT-BACKUP.md): what a backup holds,
 * worked out before anything is written. Pure: the server gathers the facts
 * about the library (what is here, which shelves exist, which sources an
 * extension provides) and this says what the file would do with them.
 *
 * The preview counts the file, which is in the user's hand, hidden series
 * included: nothing on it says a series would be hidden.
 */

/** Which app a file came from. */
export type BackupApp = 'mihon' | 'aniyomi' | 'lnreader';

export const APP_NAMES: Record<BackupApp, string> = {
	mihon: 'MIHON',
	aniyomi: 'ANIYOMI',
	lnreader: 'LNREADER'
};

/**
 * What a backup's job is called on the band and in the log. A job with this
 * label counts series in `bytes_done`/`bytes_total`, not bytes (import/index.ts,
 * `Source.counts`). Mihon's; each app's job is labelled its own way
 * (`backupLabelOf`), and a reader that tells a backup's job by its label asks
 * `isBackupLabel`, or `BACKUP_LABELS` in SQL, never this alone.
 */
export const BACKUP_LABEL = 'MIHON BACKUP';

/** An app's job: MIHON BACKUP, ANIYOMI BACKUP, LNREADER BACKUP, as the log and SETTINGS spell them. */
export const backupLabelOf = (app: BackupApp): string => `${APP_NAMES[app]} BACKUP`;

/** Every app's job label: the library's band and RESCAN's last-scan time leave all three out of a scan's. */
export const BACKUP_LABELS: readonly string[] = (Object.keys(APP_NAMES) as BackupApp[]).map(
	backupLabelOf
);

/** Whether a job is a backup's import, counting series, whichever app wrote the file. */
export const isBackupLabel = (label: string | null | undefined): boolean =>
	label != null && BACKUP_LABELS.includes(label);

/** A source the file names: an extension provides it, a repository lists it, or neither. */
export type MissingSource = {
	/** As `sourceIdOf` reads it from a key: a source's number, or `ln:<plugin>` for a novel's. */
	id: string;
	name: string;
	/** Series of the file from it. */
	series: number;
	/** The extension an added repository lists for it, when one does. */
	found: { pkg: string; extension: string; repo: string } | null;
	/**
	 * EXTENSIONS' tab for it (its `kind` parameter): `anime` for an Aniyomi
	 * source, `novels` for an LNReader plugin, null for Mihon's own.
	 */
	tab: 'anime' | 'novels' | null;
};

export type CategoryChip = {
	name: string;
	/** Series of the file in it (library series, not browsed or local ones). */
	series: number;
	/**
	 * What it becomes, ticked: a new shelf, more on a shelf of that name, or a
	 * rating (the importer's rating names, `categoryEffect`).
	 */
	effect: 'shelf' | 'adds' | 'rates';
	rating: number;
};

export type PreviewRow = {
	title: string;
	kind: Kind;
	source: string;
	sourceId: string;
	read: number;
	chapters: number;
	categories: string[];
	here: boolean;
	missing: boolean;
};

export type SameLibrary = {
	importId: number;
	at: number;
	/** In the file, not here. */
	fresh: number;
	/** In the file and here already. */
	here: number;
	/** Here, with chapters the file has read that are unread here. */
	newer: number;
	/** Brought by that import and gone from the file: they stay. */
	gone: number;
};

/**
 * Entries read and listed, counted by the unit their kind is counted in
 * (`kindUnit`: CHAPTER READ, EPISODE WATCHED…), largest first: one file can hold
 * manga and anime. The registry's English; the page draws it in the reader's language.
 */
export type UnitCount = {
	unit: { short: string; long: string; done: string };
	read: number;
	of: number;
};

export type BackupPreview = {
	app: BackupApp;
	series: number;
	sources: number;
	kinds: { kind: Kind; series: number }[];
	withReading: number;
	chaptersRead: number;
	chapters: number;
	/**
	 * `chaptersRead` and `chapters` by unit, a film's entry in none (it has no
	 * unit): empty for a file of films alone.
	 */
	units: UnitCount[];
	alreadyHere: number;
	newerReading: number;
	same: SameLibrary | null;
	missing: MissingSource[];
	categories: CategoryChip[];
	leftOut: { browsed: number; local: number; damaged: string[]; unkeyed: string[] };
	rows: PreviewRow[];
};

/**
 * A file read and planned, whichever app wrote it: what the preview, IMPORT and
 * its outcome read. Each app's reader makes one (`mihonRead` here,
 * `aniyomiRead`, `lnreaderRead`), so one preview serves all three.
 */
export type BackupRead = {
	app: BackupApp;
	/** The library series, planned as IMPORT writes them. */
	series: PlannedSeries[];
	/** A planned series' categories by its key, as the file names them. */
	categoriesOf: Map<string, string[]>;
	/**
	 * The file's categories, one chip per name, in the file's order: the library
	 * series in each. A name two of the file's lists share (an Aniyomi file's manga
	 * and anime categories) is one chip counting both.
	 */
	categories: { name: string; series: number }[];
	/** Source names by the id `sourceIdOf` reads from a key. */
	sourceNames: Map<string, string>;
	/**
	 * Every source the file names, by that id and its name, but a local one: what
	 * IMPORT records as lacking when nothing provides it (`ImportOutcome.noSource`).
	 */
	sourcesNamed: { id: string; name: string }[];
	/** Only browsed in the app, never in its library: left out. */
	browsed: number;
	/** From the app's local folder, whose files stayed on the phone: left out. */
	local: number;
	/** Titles of series that could not be read ('' for untitled). */
	damaged: string[];
	/** Titles of novels whose plugin id no key can carry (`parseNovelKey`): left out. */
	unkeyed: string[];
};

/** What the server knows about the library, for one file. */
export type LibraryFacts = {
	/**
	 * Series here by origin key, with the source URLs of their entries read
	 * here: "already here", and "newer reading" where the file has read more.
	 */
	here: Map<string, Set<string>>;
	/** Shelves by name, exactly as a shelf is found by the writer (`ensureShelf`). */
	shelves: Set<string>;
	/** Source ids an installed extension provides. */
	installed: Set<string>;
	/** What the added repositories list: an extension and the source ids it provides. */
	listings: { pkg: string; name: string; repo: string; sources: string[] }[];
	/** Earlier imports of the same app, newest first, with the keys of the series each brought. */
	earlier: { id: number; at: number; keys: Set<string> }[];
};

/**
 * A key's source, as BROWSE knows it (`sourceOfKey`): `mihon:<source id>:<url>`'s
 * and `aniyomi:<source id>:<url>`'s number, `ln:<plugin>` for
 * `lnreader:<plugin>:<path>`. A key no family reads gives its second part.
 */
export const sourceIdOf = (key: string): string => sourceOfKey(key) ?? key.split(':')[1] ?? '';

/**
 * Which earlier import was the same library (doc/IMPORT-BACKUP.md, "The same
 * library"): a backup carries no id of its own, so a library is what it
 * holds. The newest earlier import of the same app that brought series, at
 * least half of which are in this file, is the same library. A friend's other phone, or someone else's backup, shares
 * few series and is not; a library that grew shares all of the old one's.
 */
export function sameLibraryAs(
	keys: Set<string>,
	earlier: LibraryFacts['earlier']
): LibraryFacts['earlier'][number] | null {
	for (const e of earlier) {
		if (e.keys.size === 0) continue;
		let shared = 0;
		for (const k of e.keys) if (keys.has(k)) shared += 1;
		if (shared * 2 >= e.keys.size) return e;
	}
	return null;
}

/** EXTENSIONS' tab for a family's sources (browse/extensions, its `kind` parameter). */
const EXTENSIONS_TAB: Record<SourceFamily, MissingSource['tab']> = {
	mihon: null,
	aniyomi: 'anime',
	lnreader: 'novels'
};

/** EXTENSIONS' tabs in the order its own nav draws them: MANGA, ANIME, NOVELS. */
export const EXTENSIONS_TABS: readonly MissingSource['tab'][] = [null, 'anime', 'novels'];

/**
 * EXTENSIONS' tab a series' source is on, by its key's family: the one rule
 * the preview's missing sources and the result's ADD A REPOSITORY both ask. A
 * key no family reads is put on Mihon's own tab, as the preview always did.
 */
export const extensionsTabOf = (key: string | null): MissingSource['tab'] =>
	EXTENSIONS_TAB[keyFamily(key) ?? 'mihon'];

/** EXTENSIONS at a tab (`available`, `repos`), on a family's own when it has one. */
export const extensionsQuery = (tab: string, kind: MissingSource['tab'] | undefined): string =>
	kind ? `?kind=${kind}&tab=${tab}` : `?tab=${tab}`;

/** The planned series in a file whose source the importer reads as a library series. */
const isLibrary = (m: MihonBackup['manga'][number]) => m.favorite && m.source !== '0';

/**
 * A list of categories as chips, merged into `into` by name: each category's
 * library series by the `order` they name it by, in the list's own order.
 * `ordersOf` gives a library series' category orders, which name categories of
 * this list alone.
 */
export function addChips<T>(
	into: { name: string; series: number }[],
	categories: MihonCategory[],
	library: T[],
	ordersOf: (x: T) => number[]
): void {
	for (const c of categories.slice().sort((a, b) => a.order - b.order)) {
		const n = library.filter((x) => ordersOf(x).includes(c.order)).length;
		const had = into.find((x) => x.name === c.name);
		if (had) had.series += n;
		else into.push({ name: c.name, series: n });
	}
}

/** A Mihon backup read for the preview and IMPORT: `planMihon`'s plan, and what it leaves out. */
export function mihonRead(
	backup: MihonBackup,
	damaged: string[] = [],
	now = Date.now(),
	leaveOut: ReadonlySet<string> = new Set()
): BackupRead {
	const inLibrary = backup.manga.filter(isLibrary);
	const names = new Map(backup.categories.map((c) => [c.order, c.name]));
	const categories: BackupRead['categories'] = [];
	addChips(categories, backup.categories, inLibrary, (m) => m.categories);
	return {
		app: 'mihon',
		series: planMihon(backup, [], now, leaveOut).series,
		categoriesOf: new Map(
			inLibrary.map((m) => [
				`mihon:${m.source}:${m.url}`,
				m.categories.map((o) => names.get(o)).filter((n): n is string => !!n)
			])
		),
		categories,
		sourceNames: backup.sources,
		sourcesNamed: [...new Set(backup.manga.map((m) => m.source))]
			.filter((k) => k !== '0')
			.map((k) => ({ id: k, name: backup.sources.get(k) ?? `Source ${k}` })),
		browsed: backup.manga.filter((m) => !m.favorite && m.source !== '0').length,
		local: backup.manga.filter((m) => m.source === '0').length,
		damaged,
		unkeyed: []
	};
}

export function previewBackup(read: BackupRead, facts: LibraryFacts): BackupPreview {
	const series = read.series;
	const kinds = new Map<Kind, number>();
	for (const s of series) kinds.set(s.kind, (kinds.get(s.kind) ?? 0) + 1);

	const readOf = (s: PlannedSeries) => s.entries.filter((e) => e.readAt !== null);
	const keys = new Set(series.map((s) => s.originKey));
	let alreadyHere = 0;
	let newerReading = 0;
	for (const s of series) {
		const readHere = facts.here.get(s.originKey);
		if (!readHere) continue;
		alreadyHere += 1;
		if (readOf(s).some((e) => !readHere.has(e.sourceUrl))) newerReading += 1;
	}

	const bySource = new Map<string, number>();
	const tabOf = new Map<string, MissingSource['tab']>();
	for (const s of series) {
		const id = sourceIdOf(s.originKey);
		bySource.set(id, (bySource.get(id) ?? 0) + 1);
		if (!tabOf.has(id)) tabOf.set(id, extensionsTabOf(s.originKey));
	}
	const missing: MissingSource[] = [...bySource]
		.filter(([id]) => !facts.installed.has(id))
		.map(([id, n]) => {
			const l = facts.listings.find((x) => x.sources.includes(id));
			return {
				id,
				name: read.sourceNames.get(id) ?? `Source ${id}`,
				series: n,
				found: l ? { pkg: l.pkg, extension: l.name, repo: l.repo } : null,
				tab: tabOf.get(id) ?? null
			};
		})
		.sort((a, b) => Number(b.found !== null) - Number(a.found !== null) || b.series - a.series);

	const categories: CategoryChip[] = read.categories.map((c) => {
		const effect = categoryEffect(c.name);
		return {
			name: c.name,
			series: c.series,
			effect:
				effect.rating > 0 ? 'rates' : facts.shelves.has(effect.shelf ?? '') ? 'adds' : 'shelf',
			rating: effect.rating
		};
	});

	const earlier = sameLibraryAs(keys, facts.earlier);
	const same: SameLibrary | null = earlier
		? {
				importId: earlier.id,
				at: earlier.at,
				fresh: series.length - alreadyHere,
				here: alreadyHere,
				newer: newerReading,
				gone: [...earlier.keys].filter((k) => !keys.has(k)).length
			}
		: null;

	const rows: PreviewRow[] = series.map((s) => {
		const id = sourceIdOf(s.originKey);
		return {
			title: s.title,
			kind: s.kind,
			source: read.sourceNames.get(id) ?? '',
			sourceId: id,
			read: readOf(s).length,
			chapters: s.entries.length,
			categories: read.categoriesOf.get(s.originKey) ?? [],
			here: facts.here.has(s.originKey),
			missing: !facts.installed.has(id)
		};
	});

	// A kind with no unit (a film) is in no unit's count, as `kindUnit` asks of
	// a screen that concatenates one: there is no word to count its entry in.
	const units: UnitCount[] = [];
	for (const s of series) {
		const unit = kindUnit(s.kind);
		if (!unit.long) continue;
		const had = units.find((u) => u.unit.long === unit.long && u.unit.done === unit.done);
		const u = had ?? { unit, read: 0, of: 0 };
		if (!had) units.push(u);
		u.read += readOf(s).length;
		u.of += s.entries.length;
	}
	units.sort((a, b) => b.of - a.of);

	return {
		app: read.app,
		series: series.length,
		sources: bySource.size,
		kinds: [...kinds].map(([kind, n]) => ({ kind, series: n })).sort((a, b) => b.series - a.series),
		withReading: series.filter((s) => readOf(s).length > 0).length,
		chaptersRead: series.reduce((a, s) => a + readOf(s).length, 0),
		chapters: series.reduce((a, s) => a + s.entries.length, 0),
		units,
		alreadyHere,
		newerReading,
		same,
		missing,
		categories,
		leftOut: {
			browsed: read.browsed,
			local: read.local,
			damaged: read.damaged,
			unkeyed: read.unkeyed
		},
		rows
	};
}

/** SEE ALL's list: a search over titles and a tab per kind, 150 rows at a time. */
export const SEE_ALL_PAGE = 150;

export function seeAll(
	rows: PreviewRow[],
	opts: { query?: string; kind?: Kind | null; shown?: number }
): { rows: PreviewRow[]; matching: number } {
	const q = (opts.query ?? '').trim();
	const matching = rows.filter(
		(r) => (!opts.kind || r.kind === opts.kind) && (q === '' || foldFinds(r.title, q))
	);
	return { rows: matching.slice(0, opts.shown ?? SEE_ALL_PAGE), matching: matching.length };
}

/** How many titles a refusal names before it counts the rest: it is one line on the pick screen and in the log's row. */
export const REFUSAL_TITLES = 5;

/** Titles as a refusal names them: the first few, untitled as UNTITLED (as LEFT OUT draws it), then how many more. */
function titlesWords(titles: readonly string[]): string {
	const named = titles.slice(0, REFUSAL_TITLES).map((t) => t || 'UNTITLED');
	const more = titles.length - named.length;
	return (more > 0 ? [...named, `AND ${more} MORE`] : named).join(' · ');
}

/** What a file's series are called in a refusal: LNReader's are novels, Mihon's and Aniyomi's series. */
const seriesWord = (app: BackupApp, n: number): string =>
	app === 'lnreader' ? (n === 1 ? 'NOVEL' : 'NOVELS') : 'SERIES';

/**
 * The refusal of a backup none of whose library can come in
 * (doc/IMPORT-BACKUP.md, "Reading the file"), the one sentence each app's
 * reader gives (`readBackupFile`). An empty library says so, with what was
 * only browsed. A file whose series didn't read names them instead: a record
 * that didn't decode can't say whether it was in the library, so they are
 * counted as in the file, and the empty library it would otherwise look like
 * is never claimed. `unkeyed`: an LNReader library's novels no key can carry,
 * named with the preview's own why (LEFT OUT's `import_left_unkeyed`).
 * English, as every refusal the server stores (`imports.refusal`) is:
 * `refusalLines` reads its prefix back.
 */
export function nothingToBringIn(
	app: BackupApp,
	left: { browsed: number; damaged: readonly string[]; unkeyed?: readonly string[] }
): string {
	const head = `NOTHING TO BRING IN · ${backupLabelOf(app)}`;
	const { browsed, damaged, unkeyed = [] } = left;
	if (damaged.length === 0 && unkeyed.length === 0)
		return `${head} · 0 SERIES IN ITS LIBRARY · ${browsed} ONLY BROWSED`;
	const k = unkeyed.length;
	const n = damaged.length;
	return [
		head,
		...(browsed > 0 ? [`${browsed} ONLY BROWSED`] : []),
		...(k > 0
			? [
					`${k} ${seriesWord(app, k)} FROM A PLUGIN WHOSE ID NO SERIES CAN CARRY: ${titlesWords(unkeyed)}`
				]
			: []),
		...(n > 0
			? [
					`${n} ${seriesWord(app, n)} IN IT ${n === 1 ? 'DOESN’T' : 'DON’T'} READ AS ${APP_NAMES[app]}’S: ${titlesWords(damaged)}`
				]
			: [])
	].join(' · ');
}

/**
 * The refused row's two lines (Import-File-States C, D): the word, then the
 * reason. The reason is the server's sentence, which starts with the file's
 * name; NOTHING TO BRING IN is a backup none of whose library can come in
 * (`nothingToBringIn`: an empty library, or one whose series didn't read),
 * said as such.
 */
export function refusalLines(reason: string): { a: string; b: string } {
	const NOTHING = 'NOTHING TO BRING IN · ';
	if (reason.startsWith(NOTHING))
		return { a: 'NOTHING TO BRING IN', b: reason.slice(NOTHING.length) };
	if (/ OVER THE \d+ MB /.test(reason)) return { a: 'TOO LARGE TO BE A BACKUP', b: reason };
	if (/INTERRUPTED|GONE/.test(reason)) return { a: 'THE FILE DID NOT ARRIVE', b: reason };
	return { a: 'NOT A BACKUP TSUNDOKU READS', b: reason };
}

/** A file's size as the screens say it: format.ts' `bytes`, and 0 B for nothing. */
export const sizeWords = (n: number): string => bytes(n, { zero: '0 B' });

/** 2 NOV, in the viewer's own time and language: format.ts' `dateWords`, never a year. */
export const dayMonth = (at: number): string => dateWords(at);

/** 18:24, in the viewer's own time: format.ts' `clockWord`. */
export const clock = (at: number): string => clockWord(at);

/** How long a run took: 1 MIN 48 S, 12 S. */
export function took(ms: number): string {
	const s = Math.max(0, Math.round(ms / 1000));
	return s >= 60 ? `${Math.floor(s / 60)} MIN ${s % 60} S` : `${s} S`;
}

/** 1,234, and 1.234 in Portuguese: format.ts' `num`. */
export const n = num;
