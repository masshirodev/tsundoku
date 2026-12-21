import type Database from 'better-sqlite3';
import { getDb } from '../db.ts';
import { isUnder } from '../paths.ts';
import { VISIBLE_SQL, visibleWhere } from '../visibility.ts';
import type { NotRead } from '../../import/folder-plan.ts';
import { pickedSources, type PickedReport } from './folder.ts';
import { runImport, scanWaits } from './index.ts';
import { remember, takeOutUnder } from './picked.ts';
import { SERVICE_NAME, SERVICES, rootOf, type CloudService } from '../../web/cloud/services.ts';

/**
 * The web edition's cloud storage as the library keeps it (doc/WEB-CLOUD.md,
 * "What the library keeps"): one row of `cloud_source` per service, its
 * scan, and REMOVE. The sign-in is the browser's (IndexedDB, never here),
 * and the files are read through the server worker's mounts
 * (web/cloud-mount.js), reached by the bridge below.
 */

export type CloudWay = 'cloud' | 'copy';

/** What SETTINGS says was picked: Drive's files by folder, or Dropbox's and OneDrive's chosen folders. */
export type PickedSummary = {
	/** Files picked or chosen on their own. */
	files: number;
	/** The folders the picks are in (Drive), or the folders chosen (Dropbox, OneDrive), by name or path. */
	folders: string[];
};

/** A file a RESCAN found gone from the service: its path under the mount, and why. */
export type GoneFile = { path: string; why: 'gone' };

export type CloudRecord = {
	service: CloudService;
	account: string;
	way: CloudWay;
	picked: PickedSummary;
	addedAt: number;
	readAt: number | null;
	root: string;
	/** Counted as the viewer may see them, when the record is read; never stored. */
	series: number;
	files: number;
	bytes: number;
	notRead: NotRead[];
	gone: GoneFile[];
	/** Chosen folders not found at the last RESCAN (Dropbox, OneDrive). */
	missing: string[];
};

type Row = {
	service: CloudService;
	account: string;
	way: CloudWay;
	picked: string;
	added_at: number;
	read_at: number | null;
	files: number;
	bytes: number;
	not_read: string;
	gone: string;
	missing: string;
};

const parse = <T>(s: string, empty: T): T => {
	try {
		return JSON.parse(s) as T;
	} catch {
		return empty;
	}
};

const UNDER_SQL = `(s.path = @root OR substr(s.path, 1, length(@root) + 1) = @root || '/')`;

/** The series under a root the viewer may see, and the paths of those hidden from them. */
function seen(db: Database.Database, root: string, reveal: boolean) {
	const where = reveal ? '1' : VISIBLE_SQL;
	const series = (
		db
			.prepare(
				`SELECT COUNT(*) AS n FROM series s JOIN roots r ON r.id = s.root_id
				WHERE s.path != '' AND ${UNDER_SQL} AND ${where}`
			)
			.get({ root }) as { n: number }
	).n;
	const hidden = reveal
		? []
		: (
				db
					.prepare(
						`SELECT s.path FROM series s JOIN roots r ON r.id = s.root_id
						WHERE s.path != '' AND ${UNDER_SQL} AND NOT ${VISIBLE_SQL}`
					)
					.all({ root }) as { path: string }[]
			).map((h) => h.path.slice(root.length + 1));
	return { series, hidden };
}

const hiddenBy = (hidden: string[]) => (p: string) =>
	hidden.some((h) => h === '' || p === h || p.startsWith(`${h}/`));

/**
 * One service as the screens read it, for a viewer with reveal on or off:
 * the series count, NOT READ and the gone files follow reveal, as the
 * folder's do (hidden means hidden: a path carries a series' title).
 */
export function cloudRecord(
	db: Database.Database,
	service: CloudService,
	reveal: boolean
): CloudRecord | null {
	const r = db.prepare(`SELECT * FROM cloud_source WHERE service = ?`).get(service) as
		Row | undefined;
	if (!r) return null;
	const root = rootOf(service);
	const { series, hidden } = seen(db, root, reveal);
	const shown = hiddenBy(hidden);
	return {
		service: r.service,
		account: r.account,
		way: r.way,
		picked: parse<PickedSummary>(r.picked, { files: 0, folders: [] }),
		addedAt: r.added_at,
		readAt: r.read_at,
		root,
		series,
		files: r.files,
		bytes: r.bytes,
		notRead: parse<NotRead[]>(r.not_read, []).filter((n) => !shown(n.path)),
		gone: parse<GoneFile[]>(r.gone, []).filter((g) => !shown(g.path)),
		missing: parse<string[]>(r.missing, [])
	};
}

/** Every service the library reads, in the screens' order. */
export function cloudRecords(db: Database.Database, reveal: boolean): CloudRecord[] {
	return SERVICES.map((s) => cloudRecord(db, s, reveal)).filter(
		(r): r is CloudRecord => r !== null
	);
}

/**
 * The library reads this service from now on, or reads it as newly picked
 * (ADD MORE, CHOOSE): who signed in, what was picked, how it is kept.
 * Counts and when it was read stay until the next scan.
 */
export function chooseCloud(
	db: Database.Database,
	c: { service: CloudService; account: string; way: CloudWay; picked: PickedSummary },
	now: number
): void {
	db.prepare(
		`INSERT INTO cloud_source (service, account, way, picked, added_at) VALUES (?, ?, ?, ?, ?)
		ON CONFLICT (service) DO UPDATE SET account = excluded.account, way = excluded.way,
			picked = excluded.picked`
	).run(c.service, c.account, c.way, JSON.stringify(c.picked), now);
}

/** CHANGE: copied in, or read from the cloud. */
export function setCloudWay(db: Database.Database, service: CloudService, way: CloudWay): void {
	db.prepare(`UPDATE cloud_source SET way = ? WHERE service = ?`).run(way, service);
}

/** A scan of the service finished: when, what it read and named, and what a RESCAN found gone. */
export function recordCloudScan(
	db: Database.Database,
	service: CloudService,
	r: { files: number; bytes: number; notRead: NotRead[]; gone: GoneFile[]; missing: string[] },
	now: number
): void {
	db.prepare(
		`UPDATE cloud_source SET read_at = ?, files = ?, bytes = ?, not_read = ?, gone = ?, missing = ?
		WHERE service = ?`
	).run(
		now,
		r.files,
		r.bytes,
		JSON.stringify(r.notRead),
		JSON.stringify(r.gone),
		JSON.stringify(r.missing),
		service
	);
}

/** CLOSE on the gone list keeps them listed; TAKE THE N OUT (Err-Gone) clears it, once the chapters are out. */
export function clearGone(db: Database.Database, service: CloudService): void {
	db.prepare(`UPDATE cloud_source SET gone = '[]' WHERE service = ?`).run(service);
}

/**
 * TAKE THE N OUT (Err-Gone): the chapters of the files gone from the service
 * leave the library. A series left with none goes too; what the reader made
 * of a chapter goes with it, as a chapter deleted from a library folder
 * does.
 *
 * Only what the viewer was shown: with reveal off, a hidden series' gone
 * files are neither taken out nor cleared from the list (hidden means
 * hidden; doc/DELETING.md), and stay listed for reveal on. A path that names
 * no hidden series can still be a hidden series' file, so the entries are
 * read through the hidden rule too, not only the list. A series emptied
 * here is remembered by its key first, as REMOVE's take-out does
 * (`takeOutUnder`), so picking the same files again brings back its rating,
 * favourite, shelves and reading. Answers how many chapters went.
 */
export function takeOutGone(
	db: Database.Database,
	service: CloudService,
	reveal: boolean,
	now: number
): number {
	const all = cloudRecord(db, service, true);
	if (!all || all.gone.length === 0) return 0;
	const shown = new Set(cloudRecord(db, service, reveal)!.gone.map((g) => g.path));
	const root = all.root;
	const entriesOf = (path: string, where: string) => {
		const full = `${root}/${path}`;
		const slash = full.lastIndexOf('/');
		return db
			.prepare(
				`SELECT e.id, e.series_id FROM entries e JOIN series s ON s.id = e.series_id
				JOIN roots r ON r.id = s.root_id
				WHERE s.path = ? AND e.file = ? AND ${where}`
			)
			.all(full.slice(0, slash), full.slice(slash + 1)) as { id: number; series_id: number }[];
	};
	let out = 0;
	db.transaction(() => {
		const taken = new Map<number, Set<number>>();
		const kept: GoneFile[] = [];
		for (const g of all.gone) {
			// Hidden by its path: not the viewer's to take out, and still listed.
			if (!shown.has(g.path)) {
				kept.push(g);
				continue;
			}
			for (const e of entriesOf(g.path, visibleWhere(reveal)))
				taken.set(e.series_id, (taken.get(e.series_id) ?? new Set()).add(e.id));
			// A file of a hidden series under a path that names none stays listed too.
			if (!reveal && entriesOf(g.path, `NOT ${VISIBLE_SQL}`).length > 0) kept.push(g);
		}
		const count = db.prepare(`SELECT COUNT(*) FROM entries WHERE series_id = ?`).pluck();
		const keyOf = db.prepare(`SELECT origin_key FROM series WHERE id = ?`).pluck();
		const keep = db.prepare(
			`INSERT OR REPLACE INTO remembered_series (origin_key, remembered_at, state) VALUES (?, ?, ?)`
		);
		for (const [seriesId, ids] of taken) {
			const emptied = (count.get(seriesId) as number) === ids.size;
			const key = emptied ? (keyOf.get(seriesId) as string | null) : null;
			// Remembered before its chapters go, so their reading comes back with
			// the files; a restore only writes onto chapters the scan made again.
			if (key) keep.run(key, now, JSON.stringify(remember(db, seriesId)));
			for (const id of ids) db.prepare(`DELETE FROM entries WHERE id = ?`).run(id);
			out += ids.size;
			if (emptied) db.prepare(`DELETE FROM series WHERE id = ?`).run(seriesId);
		}
		if (reveal) clearGone(db, service);
		else
			db.prepare(`UPDATE cloud_source SET gone = ? WHERE service = ?`).run(
				JSON.stringify(kept),
				service
			);
	})();
	return out;
}

/**
 * REMOVE (note n6): the library stops reading the service. With `takeOut`
 * its series leave and what the reader made of each is remembered by key
 * (`remembered_series`), so picking the same files brings it back; otherwise
 * they stay, a chapter opening only if it is kept here. The sign-in and the
 * copy are the browser's to forget (web/cloud-worker.js, `forget`); nothing
 * in the cloud is touched.
 */
export function removeCloud(
	db: Database.Database,
	service: CloudService,
	opts: { takeOut: boolean },
	now: number
): number[] {
	const r = cloudRecord(db, service, true);
	if (!r) return [];
	return db
		.transaction((): number[] => {
			const ids = opts.takeOut ? takeOutUnder(db, r.root, now) : [];
			db.prepare(`DELETE FROM cloud_source WHERE service = ?`).run(service);
			return ids;
		})
		.immediate();
}

/** Whether a series' path is a service's, and which. */
export function serviceOfSeries(path: string): CloudService | null {
	for (const s of SERVICES) if (path !== '' && isUnder(path, rootOf(s))) return s;
	return null;
}

/**
 * What the web edition's server worker says of the services
 * (web/cloud-worker.js), set on `globalThis` by web/worker.js; absent on the
 * self-hosted app.
 */
export type CloudBridge = {
	state(service: CloudService): {
		root: string;
		known: boolean;
		readable: boolean;
		why: string | null;
		files: number;
		bytes: number;
	};
	/** Whether it can be read now with no window: `ok`, or SIGN IN AGAIN (`signin`, `signedout`). */
	signIn(service: CloudService): Promise<'ok' | 'signin' | 'signedout' | 'none'>;
	relist(service: CloudService): Promise<{
		files: { id: string; path: string; size: number }[];
		gone: { id: string; path: string }[];
		missing: { path: string }[];
		counts: { files: number; bytes: number };
	}>;
	copy(service: CloudService): unknown;
	keptIds(service: CloudService): Promise<string[]>;
	fileAt(
		service: CloudService,
		rel: string
	): Promise<{ id: string; size: number; kept: boolean } | null>;
};

export function cloudBridge(): CloudBridge | null {
	return (globalThis as { __tsundokuCloud?: CloudBridge }).__tsundokuCloud ?? null;
}

/** The plain folder's key name for a service: never one a picked folder could have (it has no colon). */
export const keyFolder = (service: CloudService): string => `cloud:${service}`;

/**
 * Why a service's scan refuses, as the band says it. `signin` and
 * `signedout` are the later visit's SIGN IN AGAIN; `down` is the service or
 * the network not answering.
 */
function refusal(service: CloudService, why: 'signin' | 'signedout' | 'down' | 'none'): string {
	const name = SERVICE_NAME[service].toUpperCase();
	if (why === 'down') return `${name} ISN’T ANSWERING · TRY AGAIN`;
	if (why === 'none') return `${name} · NOTHING PICKED YET`;
	return `${name} CAN’T BE READ NOW · SIGN IN AGAIN`;
}

/**
 * RESCAN of one or more services (the web edition's `?/scan` with `cloud`,
 * and its scan when the library reads no folder): each is listed again first
 * (a file gone is found here, a new one in a chosen folder comes in), then
 * their sources run as one scan, the folder's importers on each service's
 * mount. A service that can't be read now refuses, saying why: a scan of it
 * would see no files, and a source that marks what is missing would mark
 * every chapter gone.
 */
export async function startCloudScan(
	services: CloudService[],
	bridge: CloudBridge
): Promise<{ started: true; waiting: boolean } | { started: false; message: string }> {
	const db = getDb();
	const ready: {
		service: CloudService;
		bytes: number;
		gone: GoneFile[];
		missing: string[];
	}[] = [];
	for (const service of services) {
		if (!cloudRecord(db, service, true))
			return { started: false, message: refusal(service, 'none') };
		const sign = await bridge.signIn(service);
		if (sign !== 'ok') return { started: false, message: refusal(service, sign) };
		try {
			const r = await bridge.relist(service);
			ready.push({
				service,
				bytes: r.counts.bytes,
				gone: r.gone.map((g) => ({ path: g.path, why: 'gone' as const })),
				missing: r.missing.map((m) => m.path)
			});
		} catch (e) {
			const kind = (e as { kind?: string; name?: string })?.kind;
			const name = (e as { name?: string })?.name;
			return {
				started: false,
				message: refusal(service, name === 'SignInError' || kind === 'signin' ? 'signin' : 'down')
			};
		}
	}
	const waiting = scanWaits();
	const reports = new Map<CloudService, PickedReport>(
		ready.map((r) => [r.service, { notRead: [], files: 0 }])
	);
	void runImport(rootOf(ready[0]!.service), {
		covers: true,
		sources: () =>
			ready.flatMap((r) =>
				pickedSources(rootOf(r.service), keyFolder(r.service), reports.get(r.service)!, '/').map(
					(s) => ({ ...s, label: SERVICE_NAME[r.service].toUpperCase() })
				)
			),
		beforeFinish: () => {
			const now = Date.now();
			for (const r of ready) {
				const report = reports.get(r.service)!;
				// The gone files stay listed until TAKE THE N OUT; new ones join them.
				const was = cloudRecord(db, r.service, true)?.gone ?? [];
				const gone = [...was, ...r.gone.filter((g) => !was.some((w) => w.path === g.path))];
				recordCloudScan(
					db,
					r.service,
					{ ...report, bytes: r.bytes, gone, missing: r.missing },
					now
				);
			}
		}
	}).catch((e: unknown) => console.error('[import] the cloud could not be read:', e));
	return { started: true, waiting };
}
