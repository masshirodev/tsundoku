import type Database from 'better-sqlite3';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { open, readFile, type FileHandle } from 'node:fs/promises';
import { getDb } from '../db.ts';
import { seriesHolding } from '../season-facts.ts';
import { visibleWhere } from '../visibility.ts';
import { join } from '../fspath.ts';
import { importArea } from '../data-dirs.ts';
import { libraryRoot, runQueued, type Source } from './index.ts';
import { gunzipTo } from './mihon.ts';
import { ensureNamedRoot } from './write.ts';
import { listZip, readMember, ZipError, type ZipMember } from '../zip.ts';
import {
	MAX_UNPACKED_BACKUP_BYTES,
	readBackupLenient,
	type MihonBackup
} from '../../import/mihon-backup.ts';
import {
	backupLabelOf,
	mihonRead,
	nothingToBringIn,
	previewBackup,
	type BackupApp,
	type BackupPreview,
	type BackupRead,
	type LibraryFacts,
	type MissingSource
} from '../../import/backup-preview.ts';
import type { PlannedSeries } from '../../import/plan.ts';
import type { Kind } from '../../library/types.ts';
import {
	aniyomiLibrary,
	aniyomiRead,
	isAniyomi,
	readAniyomiLenient,
	type AniyomiBackup
} from '../../import/aniyomi-backup.ts';
import {
	lnMemberOf,
	lnreaderLibrary,
	lnreaderRead,
	readLnBackup,
	type LnBackup
} from '../../import/lnreader-backup.ts';
import { keyFamily, sourceOfKey } from '../../library/downloads.ts';
import { storageOf, type SourceFamily } from '../../library/kinds.ts';
import { sourceKindOfKey } from '../engine/source-kind.ts';
import { TSUNDOKU_DEVICE } from '../engine/device.ts';
import { ProtobufError } from '../../import/protobuf.ts';
import { LibraryFileRefused, type Refusal } from '../../library-file/refusal.ts';
import { isLibraryFile, keep, readHolds } from '../library-file/kept.ts';
import type { FileOutcome } from '../library-file/outcome.ts';
import { isFull as roomIsFull } from '../../web/room.ts';
import { bytes } from '../../i18n/format.ts';

/**
 * IMPORT A BACKUP's server half (doc/IMPORT-BACKUP.md): a file arrives in
 * chunks into the data folder's import area, is read before anything is
 * written, previewed, and on IMPORT runs as a scan job of one step through
 * the same writer a scan uses. The IMPORT LOG reads `imports` beside
 * `scan_jobs`.
 */

/**
 * The largest backup taken: 100 MB. A real Mihon backup of 373 series is well
 * under 1 MB gzipped (doc/IMPORT-MIHON.md's figures). A file past it is refused with a sentence before a byte
 * is kept.
 */
export const MAX_BACKUP_BYTES = 100 * 1024 * 1024;
/** The largest library file taken: highlights' clips are in it (doc/LIBRARY-FILE.md, "The way in"). */
export const MAX_LIBRARY_FILE_BYTES = 1024 * 1024 * 1024;

/**
 * One request's piece of a file. adapter-node refuses a body over
 * BODY_SIZE_LIMIT, 512 KB unless set, with a bare 413; chunks well below it
 * work under any server the app runs on, the release's included, and give
 * the pick screen its progress and CANCEL (doc/IMPORT-BACKUP.md, "The upload").
 */
export const CHUNK_BYTES = 256 * 1024;

export type ImportOrigin = 'desktop' | 'tablet' | 'phone';
export const ORIGINS: readonly ImportOrigin[] = ['desktop', 'tablet', 'phone'];

export type ImportState = 'read' | 'refused' | 'waiting' | 'running' | 'done' | 'failed';

/** What no row of `import_series` can say: kept as JSON in `imports.outcome`. */
export type ImportOutcome = {
	/** Categories left out on the preview. */
	leftOut?: string[];
	/** Shelves the import put series on, made or added to. */
	shelves?: string[];
	/** Rated by a category, and how many. */
	rated?: number;
	browsed?: number;
	local?: number;
	/** Titles of series in the file that could not be read. */
	refused?: string[];
	/** Titles of LNReader novels whose plugin id no key can carry: left out (doc/IMPORT-LNREADER.md). */
	unkeyed?: string[];
	/**
	 * Sources the file needs that no extension provided when it ran: id and the
	 * file's name for it. `tabs` is never stored: `visibleRow` (log.ts) fills it
	 * when the row is sent, with the EXTENSIONS tab each source is on for the
	 * series that still lack it, read from their keys, since the id alone can't
	 * say (a manga source and an anime source can share one). So a row stored
	 * before the tabs were read opens the right tab too.
	 */
	noSource?: { id: string; name: string; tabs?: MissingSource['tab'][] }[];
	/** Extensions installed from the preview (by name). */
	installed?: string[];
	/** A library file's own (library-file/outcome.ts): it says what is hidden, so no load hands it on. */
	file?: FileOutcome;
};

export type ImportRow = {
	id: number;
	createdAt: number;
	app: BackupApp | 'tsundoku' | '';
	fileName: string;
	fileBytes: number;
	madeAt: number | null;
	stored: string;
	origin: ImportOrigin | '';
	state: ImportState;
	refusal: string;
	jobId: number | null;
	seriesTotal: number;
	seriesDone: number;
	startedAt: number | null;
	finishedAt: number | null;
	outcome: ImportOutcome;
};

const area = () => importArea();

function rowOf(r: Record<string, unknown>): ImportRow {
	return {
		id: r.id as number,
		createdAt: r.created_at as number,
		app: r.app as ImportRow['app'],
		fileName: r.file_name as string,
		fileBytes: r.file_bytes as number,
		madeAt: r.made_at as number | null,
		stored: r.stored as string,
		origin: r.origin as ImportOrigin | '',
		state: r.state as ImportState,
		refusal: r.refusal as string,
		jobId: r.job_id as number | null,
		seriesTotal: r.series_total as number,
		seriesDone: r.series_done as number,
		startedAt: r.started_at as number | null,
		finishedAt: r.finished_at as number | null,
		outcome: JSON.parse((r.outcome as string) || '{}') as ImportOutcome
	};
}

/**
 * The imports this process has queued or is running. Only its promise moves a
 * row on from `running` or `waiting`, and the queue a `waiting` row waits in
 * is in memory: a row in either state that is not here was left by a process
 * that died (a restart, a crash), and nothing will ever finish it.
 */
const live = new Set<number>();
/** For the open of a library file, whose run is its own (library-file/open.ts). */
export const importIsLive = (id: number): boolean => live.has(id);
export const holdLive = (id: number): void => void live.add(id);
export const letLive = (id: number): void => void live.delete(id);

/**
 * Close the imports a dead process left `running` or `waiting`: `failed`, so
 * the result page says STOPPED with what it wrote (the series it wrote stay,
 * as a stopped scan's do). Run where rows are read, never from `run()`'s
 * closeDeadJobs, where a second import is legitimately waiting while the
 * first one's job opens.
 */
export function closeDeadImports(db: Database.Database = getDb(), now = Date.now()): void {
	const rows = db.prepare(`SELECT id FROM imports WHERE state IN ('running', 'waiting')`).all() as {
		id: number;
	}[];
	for (const r of rows) if (!live.has(r.id)) closeDead(db, r.id, now);
}

function closeDead(db: Database.Database, id: number, now: number): void {
	db.prepare(
		`UPDATE imports SET state = 'failed', finished_at = COALESCE(finished_at, ?)
		WHERE id = ? AND state IN ('running', 'waiting')`
	).run(now, id);
}

export function importRow(id: number, db: Database.Database = getDb()): ImportRow | null {
	const read = () =>
		db.prepare(`SELECT * FROM imports WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
	let r = read();
	if (r && (r.state === 'running' || r.state === 'waiting') && !live.has(id)) {
		closeDead(db, id, Date.now());
		r = read();
	}
	return r ? rowOf(r) : null;
}

// ---- reading a file ------------------------------------------------------------

/** What a file is, read before anything is written: each app's file, decoded. */
export type Reading =
	| { ok: true; app: 'mihon'; backup: MihonBackup; damaged: string[] }
	| { ok: true; app: 'aniyomi'; backup: AniyomiBackup; damaged: string[] }
	| { ok: true; app: 'lnreader'; backup: LnBackup; damaged: string[] }
	| { ok: false; app: BackupApp | ''; reason: string };

/**
 * A file read, planned as IMPORT plans it (`BackupRead`): the one shape the
 * preview, IMPORT and its outcome read, whichever app wrote the file.
 * `leaveOut`: the categories left out on the preview, by name. Each series is
 * of the kind IMPORT writes (`withSourceKinds`).
 */
export function plannedOf(
	reading: Extract<Reading, { ok: true }>,
	now: number,
	leaveOut: ReadonlySet<string> = new Set(),
	db: Database.Database = getDb()
): BackupRead {
	switch (reading.app) {
		case 'mihon':
			return withSourceKinds(mihonRead(reading.backup, reading.damaged, now, leaveOut), db);
		case 'aniyomi':
			return withSourceKinds(aniyomiRead(reading.backup, reading.damaged, now, leaveOut), db);
		case 'lnreader':
			return withSourceKinds(
				lnreaderRead(reading.backup, reading.damaged, pluginNamesOf(db), now, leaveOut),
				db
			);
	}
}

/**
 * Each planned series as the kind the writer makes it: the kind its source is
 * set to serve, else the plan's own (write.ts' insert, `sourceKindOfKey(key)
 * ?? kind`, the same expression), so the preview counts a films source's
 * anime as the film IMPORT writes and a manhwa source's manga as a manhwa.
 * Asked once per source per call: a backup holds thousands of series from a
 * few sources. A series already here keeps its own kind at IMPORT; the
 * preview shows the source's (doc/IMPORT-BACKUP.md, "The preview").
 */
function withSourceKinds(read: BackupRead, db: Database.Database): BackupRead {
	const asked = new Map<string, Kind | null>();
	const kindOf = (s: PlannedSeries): Kind => {
		const source = `${keyFamily(s.originKey)} ${sourceOfKey(s.originKey)}`;
		if (!asked.has(source)) asked.set(source, sourceKindOfKey(s.originKey, db));
		return asked.get(source) ?? s.kind;
	};
	return { ...read, series: read.series.map((s) => ({ ...s, kind: kindOf(s) })) };
}

/**
 * A plugin's name by its id, for a novel's `source:` tag and the preview: the
 * installed plugin's (`novel_plugins`), else what an added repository lists it
 * as (`novel_listings`). A plugin neither knows is named by its id
 * (`lnreaderRead`).
 */
function pluginNamesOf(db: Database.Database): Map<string, string> {
	const names = new Map<string, string>();
	for (const r of db
		.prepare(
			`SELECT l.plugin, l.listing FROM novel_listings l JOIN novel_repos r ON r.id = l.repo_id
			ORDER BY r.failed_at IS NOT NULL DESC, r.id DESC`
		)
		.all() as { plugin: string; listing: string }[]) {
		try {
			const name = (JSON.parse(r.listing) as { name?: unknown }).name;
			if (typeof name === 'string' && name) names.set(r.plugin, name);
		} catch {
			// A listing that doesn't parse names nothing.
		}
	}
	for (const r of db.prepare(`SELECT id, name FROM novel_plugins`).all() as {
		id: string;
		name: string;
	}[])
		if (r.name) names.set(r.id, r.name);
	return names;
}

/**
 * The bytes already held, as the handle `listZip` and `readMember` read
 * (`read` at a position, and `stat`). Not a second handle on the upload's
 * file: CANCEL may delete it meanwhile, and a file still open can't be removed
 * everywhere (`dropUpload`). The bytes are whole in memory already, under the
 * upload's 100 MB.
 */
function bytesHandle(bytes: Uint8Array): FileHandle {
	const handle = {
		read: async (buf: Uint8Array, offset: number, length: number, position: number) => {
			const part = bytes.subarray(position, Math.min(bytes.length, position + length));
			buf.set(part, offset);
			return { bytesRead: part.length, buffer: buf };
		},
		stat: async () => ({ size: bytes.length })
	};
	return handle as unknown as FileHandle;
}

const decoder = new TextDecoder('utf-8');

/**
 * A zip, read as LNReader's backup (doc/IMPORT-LNREADER.md): its members found
 * by base name, the ones it reads capped together before any is inflated, and
 * each novel read on its own. `notOne` words a refusal as every other is.
 */
async function readLnZip(
	bytes: Uint8Array,
	maxRaw: number,
	notOne: (why: string, app?: BackupApp | '') => Reading
): Promise<Reading> {
	const fh = bytesHandle(bytes);
	let members: ZipMember[];
	try {
		members = await listZip(fh, bytes.length);
	} catch (e) {
		// ZIP64 among them: a refusal with a sentence, never a crash.
		if (e instanceof ZipError) return notOne('A ZIP THAT DOESN’T READ');
		throw e;
	}
	const wanted = members.filter((m) => {
		const part = lnMemberOf(m.name);
		return part === 'novel' || part === 'category';
	});
	const novels = wanted.filter((m) => lnMemberOf(m.name) === 'novel');
	// A CBZ, an EPUB or any other zip chosen by mistake: no novel, and no
	// Version.json to say it is a backup of an empty library.
	if (novels.length === 0 && !members.some((m) => lnMemberOf(m.name) === 'version'))
		return notOne('A ZIP WITH NO LNREADER NOVEL IN IT');
	// zip.ts caps each member at its own claimed size; many small members each
	// claiming a lot still add up, so the ones read are capped together, as
	// the gzip's limit caps a .tachibk.
	const claimed = wanted.reduce((a, m) => a + m.size, 0);
	if (claimed > maxRaw)
		return notOne(
			`IT UNPACKS TO MORE THAN THE ${maxRaw / 1024 / 1024} MB A BACKUP MAY HOLD`,
			'lnreader'
		);
	const texts: { name: string; text: string }[] = [];
	const unread: string[] = [];
	for (const m of wanted) {
		try {
			texts.push({ name: m.name, text: decoder.decode(await readMember(fh, m)) });
		} catch (e) {
			if (!(e instanceof ZipError)) throw e;
			// A novel whose bytes don't inflate is refused untitled; its name is inside them.
			if (lnMemberOf(m.name) === 'novel') unread.push('');
		}
	}
	const { backup, damaged } = readLnBackup(texts);
	const { library, browsed, unkeyed } = lnreaderLibrary(backup);
	// The members that didn't read, and the novels no key can carry, are
	// named, not taken for an empty library or offered as IMPORT 0 SERIES.
	if (library === 0)
		return {
			ok: false,
			app: 'lnreader',
			reason: nothingToBringIn('lnreader', { browsed, damaged: [...damaged, ...unread], unkeyed })
		};
	return { ok: true, app: 'lnreader', backup, damaged: [...damaged, ...unread] };
}

/** Mihon names its backups `app.mihon_2026-11-02_03-14.tachibk`: when it was made. */
export function madeAtOf(name: string): number | null {
	const m = /(\d{4})-(\d{2})-(\d{2})_(\d{2})-(\d{2})/.exec(name);
	if (!m) return null;
	const t = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]).getTime();
	return Number.isFinite(t) ? t : null;
}

/** The most a file may inflate to: ten times the upload limit (mihon-backup.ts says why). */
export const MAX_RAW_BYTES = MAX_UNPACKED_BACKUP_BYTES;

export async function readBackupFile(
	bytes: Uint8Array,
	name: string,
	maxRaw = MAX_RAW_BYTES
): Promise<Reading> {
	const upper = name.toUpperCase();
	const notOne = (why: string, app: BackupApp | '' = ''): Reading => ({
		ok: false,
		app,
		reason: `${upper} · ${why} · NOTHING CHANGED`
	});
	if (bytes.length === 0) return notOne('AN EMPTY FILE');
	// A zip: what LNReader writes.
	if (bytes[0] === 0x50 && bytes[1] === 0x4b) return readLnZip(bytes, maxRaw, notOne);
	if (bytes[0] !== 0x1f || bytes[1] !== 0x8b)
		return notOne('NOT A LIBRARY FILE OR A BACKUP TSUNDOKU READS');
	let raw: Uint8Array;
	try {
		raw = await gunzipTo(bytes, maxRaw);
	} catch (e) {
		if ((e as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE')
			return notOne(
				`IT UNPACKS TO MORE THAN THE ${maxRaw / 1024 / 1024} MB A BACKUP MAY HOLD`,
				'mihon'
			);
		return notOne('A .tachibk THAT ISN’T WHOLE (CUT OFF IN THE COPY)', 'mihon');
	}
	let read: ReturnType<typeof readBackupLenient>;
	try {
		read = readBackupLenient(raw);
	} catch (e) {
		if (e instanceof ProtobufError) return notOne('ITS CONTENTS DON’T READ AS A BACKUP');
		throw e;
	}
	// Any of Aniyomi's own top-level fields: its anime would otherwise be
	// dropped by a read as Mihon's (doc/IMPORT-BACKUP.md, "Which app").
	if (isAniyomi(read.fields)) {
		const ani = readAniyomiLenient(raw, read);
		const b = ani.backup;
		if (
			b.manga.manga.length === 0 &&
			b.manga.categories.length === 0 &&
			b.anime.length === 0 &&
			b.animeCategories.length === 0 &&
			ani.damaged.length === 0
		)
			return notOne('NO LIBRARY IN IT: NOT AN ANIYOMI BACKUP');
		const { library, browsed } = aniyomiLibrary(b);
		// Its damaged series let it past the check above, and are named here.
		if (library === 0)
			return {
				ok: false,
				app: 'aniyomi',
				reason: nothingToBringIn('aniyomi', { browsed, damaged: ani.damaged })
			};
		return { ok: true, app: 'aniyomi', backup: b, damaged: ani.damaged };
	}
	const { backup, damaged } = read;
	if (backup.manga.length === 0 && backup.categories.length === 0 && damaged.length === 0)
		return notOne('NO LIBRARY IN IT: NOT A MIHON BACKUP');
	const library = backup.manga.filter((m) => m.favorite && m.source !== '0').length;
	if (library === 0) {
		const browsed = backup.manga.filter((m) => !m.favorite).length;
		// Its damaged series let it past the check above, and are named here.
		return { ok: false, app: 'mihon', reason: nothingToBringIn('mihon', { browsed, damaged }) };
	}
	return { ok: true, app: 'mihon', backup, damaged };
}

// ---- the upload ----------------------------------------------------------------

type Upload = {
	name: string;
	size: number;
	origin: ImportOrigin;
	path: string;
	/**
	 * Held open while the pieces come, never appended to: in a tab an append
	 * writes the whole file again (web/fs-store.js).
	 */
	to: { write(bytes: Uint8Array): Promise<unknown>; close(): Promise<void> };
	written: number;
	/** Told by its first bytes (library-file/kept.ts). */
	library: boolean;
	/** Its last piece is in, and the file is being read. */
	reading: boolean;
};
/**
 * The uploads under way, until each is a row: one whose last piece is in stays
 * here while its file is read, so a CANCEL meanwhile still finds it, and
 * clearStale leaves its file alone.
 */
const uploads = new Map<string, Upload>();

const INTERRUPTED = 'THE UPLOAD WAS INTERRUPTED · CHOOSE THE FILE AGAIN';

export type ChunkAnswer =
	| { state: 'more'; token: string; written: number }
	| { state: 'read'; id: number }
	/** `refusal`: what is wrong with a library file, for the page to word. */
	| { state: 'refused'; id: number | null; reason: string; refusal?: Refusal | NoRoom };
export type NoRoom = { reason: 'no-room' };

/**
 * The disk's, the browser's or SQLite's way of saying there is no room:
 * `web/room.ts`' one reading, whose I/O error means no room only in a tab
 * (on a computer it is the disk failing, and says so as itself).
 */
export const isFull = (e: unknown): boolean =>
	// Read with care: scripts run this folder under plain Node, which defines no edition.
	roomIsFull(e, typeof __WEB_EDITION__ !== 'undefined' && __WEB_EDITION__);

/** What a file name may carry into a path: its own name, no folders. */
const safeName = (name: string) =>
	name
		.replace(/[\\/]/g, '_')
		.replace(/[^\w.\- ()[\]]/g, '_')
		.slice(0, 120) || 'backup';

/**
 * A file past the limit, refused before a byte is kept: the sentence the pick
 * screen shows ("a file past it is refused with a sentence, not a 413
 * page").
 */
export const tooLarge = (name: string, size: number, most = MAX_BACKUP_BYTES) =>
	`${name.toUpperCase()} · ${bytes(size)} · OVER THE ${
		most === MAX_BACKUP_BYTES ? `${most / 1024 / 1024} MB A BACKUP` : '1 GB A LIBRARY FILE'
	} MAY BE · NOTHING CHANGED`;

/**
 * One piece of a file. The first (offset 0, no token) opens the upload and
 * answers its token; each next one must start where the last ended. The last
 * piece reads the whole file and answers what it is.
 */
export async function receiveChunk(
	head: { token: string | null; name: string; size: number; offset: number; origin: ImportOrigin },
	bytes: Uint8Array,
	now = Date.now()
): Promise<ChunkAnswer> {
	if (!Number.isSafeInteger(head.size) || head.size < 0)
		return { state: 'refused', id: null, reason: 'NO SIZE GIVEN · NOTHING CHANGED' };
	let token = head.token;
	let u = token ? uploads.get(token) : undefined;
	// The first piece says which of the two it is.
	const library = u ? u.library : head.offset === 0 && isLibraryFile(bytes);
	const most = library ? MAX_LIBRARY_FILE_BYTES : MAX_BACKUP_BYTES;
	if (head.size > most)
		return { state: 'refused', id: null, reason: tooLarge(head.name, head.size, most) };
	if (bytes.length > CHUNK_BYTES)
		return { state: 'refused', id: null, reason: 'A PIECE TOO LARGE · NOTHING CHANGED' };
	if (!u) {
		if (head.offset !== 0 || token) return { state: 'refused', id: null, reason: INTERRUPTED };
		token = randomBytes(12).toString('hex');
		mkdirSync(area(), { recursive: true });
		const path = join(area(), `upload-${token}.part`);
		u = {
			name: head.name,
			size: head.size,
			origin: head.origin,
			path,
			to: await open(path, 'w'),
			written: 0,
			library,
			reading: false
		};
		uploads.set(token, u);
	}
	// A piece sent twice: refused, and the file the first one completed goes on.
	if (u.reading) return { state: 'refused', id: null, reason: INTERRUPTED };
	if (head.offset !== u.written || u.written + bytes.length > u.size) {
		await cancelUpload(token!);
		return { state: 'refused', id: null, reason: INTERRUPTED };
	}
	// Counted before it is written, so the same piece sent twice is out of place.
	u.written += bytes.length;
	const last = u.written === u.size;
	if (last) u.reading = true;
	try {
		await u.to.write(bytes);
		if (!last)
			return uploads.get(token!) === u
				? { state: 'more', token: token!, written: u.written }
				: { state: 'refused', id: null, reason: INTERRUPTED };
		await u.to.close();
	} catch (e) {
		await dropUpload(token!, u);
		if (isFull(e))
			return {
				state: 'refused',
				id: null,
				reason: 'NO ROOM FOR IT HERE · NOTHING CHANGED',
				refusal: { reason: 'no-room' }
			};
		throw e;
	}
	try {
		return await finish(token!, u, now);
	} catch (e) {
		// CANCELLED under its reader, which found the file gone.
		if (uploads.get(token!) !== u) return { state: 'refused', id: null, reason: INTERRUPTED };
		throw e;
	} finally {
		uploads.delete(token!);
	}
}

/** Its file goes with it: a file still open can't be removed everywhere, so it is closed first. */
async function dropUpload(token: string, u: Upload): Promise<void> {
	uploads.delete(token);
	await u.to.close().catch(() => {});
	rmSync(u.path, { force: true });
}

/** CANCEL: answers once the pieces are gone. */
export async function cancelUpload(token: string): Promise<void> {
	const u = uploads.get(token);
	if (u) await dropUpload(token, u);
}

/**
 * A whole file: read it, and keep it only when it is a backup it reads. A
 * refused file is deleted and its row is kept, for the IMPORT LOG ("NOT
 * READ"). Previews nobody imported are cleared after a day.
 */
async function finish(token: string, u: Upload, now: number): Promise<ChunkAnswer> {
	const db = getDb();
	clearStale(db, now);
	if (u.library) return finishLibraryFile(token, u, now);
	const bytes = new Uint8Array(await readFile(u.path));
	const r = await readBackupFile(bytes, u.name);
	// CANCELLED while it was read: the file is gone, and no row is made of it.
	if (uploads.get(token) !== u) return { state: 'refused', id: null, reason: INTERRUPTED };
	const id = Number(
		db
			.prepare(
				`INSERT INTO imports (created_at, app, file_name, file_bytes, made_at, origin, state, refusal, series_total)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
			)
			.run(
				now,
				r.app,
				u.name,
				bytes.length,
				madeAtOf(u.name),
				u.origin,
				r.ok ? 'read' : 'refused',
				r.ok ? '' : r.reason,
				r.ok ? plannedOf(r, now).series.length : 0
			).lastInsertRowid
	);
	if (!r.ok) {
		rmSync(u.path, { force: true });
		return { state: 'refused', id, reason: r.reason };
	}
	const stored = join(area(), `${id}-${safeName(u.name)}`);
	renameSync(u.path, stored);
	db.prepare(`UPDATE imports SET stored = ? WHERE id = ?`).run(stored, id);
	return { state: 'read', id };
}

/**
 * A library file, whole: checked from its first block to its last, and kept
 * with what it holds. A locked one says nothing until its password is right, so
 * its row says only that it is.
 */
async function finishLibraryFile(token: string, u: Upload, now: number): Promise<ChunkAnswer> {
	const db = getDb();
	let holds: Awaited<ReturnType<typeof readHolds>> | null = null;
	let refusal: Refusal | null = null;
	try {
		holds = await readHolds(u.path, null);
	} catch (e) {
		if (!(e instanceof LibraryFileRefused)) throw e;
		refusal = e.refusal;
	}
	if (uploads.get(token) !== u) return { state: 'refused', id: null, reason: INTERRUPTED };
	const locked = refusal?.reason === 'locked';
	const file: FileOutcome = {
		...(locked ? { locked } : {}),
		...(refusal && !locked ? { refusal } : {})
	};
	const id = Number(
		db
			.prepare(
				`INSERT INTO imports (created_at, app, file_name, file_bytes, made_at, origin, state, refusal, series_total, outcome)
				VALUES (?, 'tsundoku', ?, ?, ?, ?, ?, ?, 0, ?)`
			)
			.run(
				now,
				u.name,
				u.size,
				holds?.manifest.savedAt ?? null,
				u.origin,
				refusal && !locked ? 'refused' : 'read',
				refusal && !locked ? refusal.reason : '',
				JSON.stringify({ file } satisfies ImportOutcome)
			).lastInsertRowid
	);
	if (refusal && !locked) {
		rmSync(u.path, { force: true });
		return { state: 'refused', id, reason: refusal.reason, refusal };
	}
	const stored = join(area(), `${id}-${safeName(u.name)}`);
	renameSync(u.path, stored);
	db.prepare(`UPDATE imports SET stored = ? WHERE id = ?`).run(stored, id);
	if (holds) keep(id, { path: stored, password: null, holds }, now);
	return { state: 'read', id };
}

const DAY = 24 * 60 * 60 * 1000;

/** A preview left a day without IMPORT: its file goes, and its row, which no log shows. */
function clearStale(db: Database.Database, now: number): void {
	const stale = db
		.prepare(`SELECT id, stored FROM imports WHERE state = 'read' AND created_at < ?`)
		.all(now - DAY) as { id: number; stored: string }[];
	for (const s of stale) {
		// IMPORT was pressed on it, and its file is being read.
		if (live.has(s.id)) continue;
		if (s.stored) rmSync(s.stored, { force: true });
		db.prepare(`DELETE FROM imports WHERE id = ?`).run(s.id);
	}
	// Pieces of an upload a restart forgot.
	if (!existsSync(area())) return;
	for (const n of readdirSync(area()))
		if (n.startsWith('upload-') && n.endsWith('.part')) {
			const path = join(area(), n);
			const arriving = [...uploads.values()].some((u) => u.path === path);
			if (!arriving && statSync(path).mtimeMs < now - DAY) rmSync(path, { force: true });
		}
}

// ---- the preview ---------------------------------------------------------------

/** The stored file read again: a preview is cheap next to an import. */
async function readStored(row: ImportRow): Promise<Reading> {
	if (!row.stored || !existsSync(row.stored))
		return {
			ok: false,
			app: row.app === 'tsundoku' ? '' : row.app,
			reason: 'THE FILE IS GONE · CHOOSE IT AGAIN'
		};
	return readBackupFile(new Uint8Array(await readFile(row.stored)), row.fileName);
}

/**
 * The shelves here by name, as a viewer may be told of them: with reveal off, not one
 * only hidden series are on (`listShelves`' rule). A preview that called such a shelf
 * already here would say that it is.
 */
export function shelfNames(db: Database.Database, reveal: boolean): string[] {
	return db
		.prepare(
			`SELECT c.name FROM collections c
			WHERE NOT EXISTS (SELECT 1 FROM collection_series WHERE collection_id = c.id)
				OR EXISTS (SELECT 1 FROM collection_series cs JOIN series s ON s.id = cs.series_id
					JOIN roots r ON r.id = s.root_id WHERE cs.collection_id = c.id AND ${visibleWhere(reveal)})`
		)
		.pluck()
		.all() as string[];
}

/**
 * The library's side of a preview: what is here, the shelves, the sources.
 * What is here, and what an earlier import brought, follow reveal: with it
 * off, a hidden series is neither ALREADY HERE nor GONE, and a shelf only such
 * series are on isn't here, so nothing on the preview says one exists.
 */
/** The key families an app's file brings series in: Aniyomi's manga are Mihon's. */
const FAMILIES: Record<BackupApp, SourceFamily[]> = {
	mihon: ['mihon'],
	aniyomi: ['mihon', 'aniyomi'],
	lnreader: ['lnreader']
};

export function libraryFacts(
	app: BackupApp,
	exceptImport: number,
	db: Database.Database = getDb(),
	reveal = true
): LibraryFacts {
	const here = new Map<string, Set<string>>();
	// A series by its key, and a book of a group by its own (`entry_origins`):
	// a group has no key, and each book is the manga it was at its source.
	// The families the app's series are keyed in: an anime from Aniyomi is
	// `aniyomi:`, a novel from LNReader `lnreader:`, and Aniyomi's manga are Mihon's.
	const families = FAMILIES[app];
	const ofFamily = (col: string) =>
		`(${families.map((f) => `substr(${col}, 1, ${f.length + 1}) = '${f}:'`).join(' OR ')})`;
	const rows = db
		.prepare(
			`SELECT s.origin_key AS k, e.source_url AS u FROM series s JOIN roots r ON r.id = s.root_id
			LEFT JOIN entries e ON e.series_id = s.id AND e.read_at IS NOT NULL
			WHERE ${ofFamily('s.origin_key')} AND ${visibleWhere(reveal)}
			UNION ALL
			SELECT eo.origin_key, CASE WHEN e.read_at IS NOT NULL THEN e.source_url END
			FROM entry_origins eo JOIN entries e ON e.id = eo.entry_id
			JOIN series s ON s.id = e.series_id JOIN roots r ON r.id = s.root_id
			WHERE ${ofFamily('eo.origin_key')} AND ${visibleWhere(reveal)}`
		)
		.all() as { k: string; u: string | null }[];
	for (const r of rows) {
		const set = here.get(r.k) ?? new Set<string>();
		if (r.u) set.add(r.u);
		here.set(r.k, set);
	}
	const shelves = new Set(shelfNames(db, reveal));
	// An extension's sources by their number; an LNReader plugin as `ln:<id>`,
	// the id a novel's key gives (`sourceIdOf`), installed as an extension is:
	// loaded, not failed.
	const installed = new Set([
		...(
			db
				.prepare(
					`SELECT s.id FROM engine_sources s JOIN engine_extensions e ON e.pkg = s.pkg WHERE e.failed = ''`
				)
				.all() as { id: string }[]
		).map((r) => r.id),
		...(families.includes('lnreader')
			? (db.prepare(`SELECT id FROM novel_plugins WHERE failed = ''`).all() as { id: string }[])
			: []
		).map((r) => `ln:${r.id}`)
	]);
	// What an added repository lists, read as EXTENSIONS reads it (engine_listings).
	const listings = (
		db
			.prepare(
				`SELECT l.listing, r.name AS repo FROM engine_listings l JOIN engine_repos r ON r.id = l.repo_id
				ORDER BY r.failed_at IS NOT NULL, r.id`
			)
			.all() as { listing: string; repo: string }[]
	).map((r) => {
		const l = JSON.parse(r.listing) as { pkg: string; name: string; sources: { id: string }[] };
		return { pkg: l.pkg, name: l.name, repo: r.repo, sources: l.sources.map((x) => x.id) };
	});
	// A plugin an added repository lists: EXTENSIONS' INSTALL takes it as
	// `ln:<id>` (`pluginOf`, browse/extensions/select.server.ts).
	if (families.includes('lnreader'))
		for (const r of db
			.prepare(
				`SELECT l.listing, r.name AS repo FROM novel_listings l JOIN novel_repos r ON r.id = l.repo_id
				ORDER BY r.failed_at IS NOT NULL, r.id`
			)
			.all() as { listing: string; repo: string }[]) {
			const l = JSON.parse(r.listing) as { id: string; name: string };
			listings.push({ pkg: `ln:${l.id}`, name: l.name, repo: r.repo, sources: [`ln:${l.id}`] });
		}
	const earlier = (
		db
			.prepare(
				`SELECT id, finished_at FROM imports WHERE app = ? AND state = 'done' AND id != ?
				ORDER BY finished_at DESC, id DESC`
			)
			.all(app, exceptImport) as { id: number; finished_at: number }[]
	).map((i) => ({
		id: i.id,
		at: i.finished_at,
		keys: new Set(
			(
				db
					.prepare(
						`SELECT s.origin_key AS k FROM import_series i JOIN series s ON s.id = i.series_id
						JOIN roots r ON r.id = s.root_id
						WHERE i.import_id = ? AND s.origin_key IS NOT NULL AND ${visibleWhere(reveal)}
						UNION
						SELECT eo.origin_key FROM import_series i JOIN series s ON s.id = i.series_id
						JOIN roots r ON r.id = s.root_id JOIN entries e ON e.series_id = s.id
						JOIN entry_origins eo ON eo.entry_id = e.id
						WHERE i.import_id = ? AND ${visibleWhere(reveal)}`
					)
					.all(i.id, i.id) as { k: string }[]
			).map((r) => r.k)
		)
	}));
	return { here, shelves, installed, listings, earlier };
}

export type Previewed =
	| { ok: true; row: ImportRow; preview: BackupPreview }
	| { ok: false; row: ImportRow; reason: string };

export async function previewImport(
	id: number,
	reveal: boolean,
	now = Date.now()
): Promise<Previewed | null> {
	const row = importRow(id);
	if (!row) return null;
	if (row.state === 'refused') return { ok: false, row, reason: row.refusal };
	const r = await readStored(row);
	if (!r.ok) return { ok: false, row, reason: r.reason };
	return {
		ok: true,
		row,
		preview: previewBackup(plannedOf(r, now), libraryFacts(r.app, row.id, getDb(), reveal))
	};
}

// ---- IMPORT --------------------------------------------------------------------

/**
 * IMPORT: the file runs as a scan job of one step, after any scan or import
 * running (one at a time). Returns once the file is read and queued; the page
 * follows the row. Refused when the row is not a preview waiting for it.
 */
export async function startBackupImport(
	id: number,
	opts: { leaveOut?: string[]; covers?: boolean } = {}
): Promise<{ started: true } | { started: false; reason: string }> {
	const db = getDb();
	const row = importRow(id, db);
	// Live already: another press has it, and is reading its file.
	if (!row || row.state !== 'read' || row.app === 'tsundoku' || live.has(id))
		return { started: false, reason: 'NOT A PREVIEW WAITING' };
	const leaveOut = new Set(opts.leaveOut ?? []);
	const set = (sql: string, ...args: unknown[]) => db.prepare(sql).run(...args, id);
	// Live from here until its promise settles; a row read meanwhile stays as
	// written. Taken before the file is read, which is awaited: this is what
	// refuses a second press meanwhile.
	live.add(id);
	// Only the queue's then/catch below takes a started row out of `live`: a
	// throw before it (a malformed `engine_listings` row read by
	// `libraryFacts`) left the row `running` and live, so its page polled until
	// a restart. Now it fails where it stands, with a reason the page draws.
	try {
		const reading = await readStored(row);
		if (!reading.ok) {
			live.delete(id);
			return { started: false, reason: reading.reason };
		}
		return queueBackupImport(id, row, reading, leaveOut, set, opts.covers);
	} catch (e) {
		live.delete(id);
		console.error('[import] the backup could not start:', e);
		db.prepare(
			`UPDATE imports SET state = 'failed', finished_at = ? WHERE id = ? AND state IN ('read', 'running', 'waiting')`
		).run(Date.now(), id);
		return { started: false, reason: COULD_NOT_START };
	}
}

/** Why an IMPORT that threw before its run failed; the error itself is in the server's log. */
export const COULD_NOT_START = 'THE LIBRARY’S OWN RECORDS COULD NOT BE READ · SEE THE SERVER’S LOG';

/**
 * Where a backup's series lands, found as ADD finds it, by its own call: a
 * manga in the Source's own root (`Mihon`); an anime in its kind's storage
 * root by name, the source's kind first, as `writeAnime` does
 * (engine/anime-source.ts), so a films source's entry is the Movies root's; a
 * novel in the `Library` root at tsundoku's own device folder, as `addNovel`
 * does (novels/source.ts, `novelRoot`). A library whose `Anime` root sits
 * elsewhere gets its anime there.
 */
function seriesRoot(db: Database.Database, s: PlannedSeries): number | null {
	const family = keyFamily(s.originKey);
	if (family === 'aniyomi') {
		const st = storageOf(sourceKindOfKey(s.originKey, db) ?? s.kind);
		return ensureNamedRoot(db, st.folder, join(libraryRoot(), st.folder), false);
	}
	if (family === 'lnreader')
		return ensureNamedRoot(
			db,
			'Library',
			join(libraryRoot(), 'devices', TSUNDOKU_DEVICE, 'Library'),
			false
		);
	return null;
}

function queueBackupImport(
	id: number,
	row: NonNullable<ReturnType<typeof importRow>>,
	reading: Extract<Reading, { ok: true }>,
	leaveOut: Set<string>,
	set: (sql: string, ...args: unknown[]) => unknown,
	covers: boolean | undefined
): { started: true } {
	const db = getDb();
	set(
		`UPDATE imports SET state = 'running', started_at = ?, outcome = ? WHERE id = ?`,
		Date.now(),
		'{}'
	);
	const library = libraryRoot();
	const shelves = new Set<string>();
	let rated = 0;
	const installedAtStart = libraryFacts(reading.app, id, db).installed;
	// What the outcome says it left out does not depend on when it is planned;
	// the series IMPORT writes are planned at the run's own time, below.
	const read = plannedOf(reading, Date.now(), leaveOut);
	const source: Source = {
		name: 'Mihon',
		label: backupLabelOf(reading.app),
		device: null,
		// The root a `Mihon/` folder's backup writes to, whether the folder
		// exists or not: one Mihon root, so a later scan of a backup dropped
		// there finds these series by their keys. An anime or a novel lands
		// where ADD puts one (`seriesRoot`).
		root: join(library, 'Mihon'),
		mihonRootAt: join(library, 'Mihon'),
		rootFor: seriesRoot,
		// Another app's file: its words speak for the source (doc/SERIES.md).
		phoneApp: true,
		hidden: false,
		markMissing: false,
		// Progress counts series written, not bytes: the file is read whole first.
		counts: 'series',
		bytes: async () => 0,
		plan: async (_progress, now) => {
			const plan = plannedOf(reading, now, leaveOut);
			db.prepare(`UPDATE imports SET series_total = ? WHERE id = ?`).run(plan.series.length, id);
			return { series: plan.series, skipped: plan.browsed, backup: row.stored };
		},
		started: (d, jobId) =>
			d
				.prepare(`UPDATE imports SET job_id = ?, state = 'running', started_at = ? WHERE id = ?`)
				.run(jobId, Date.now(), id),
		written: (d, s, created) => {
			// The series that holds the key: a group, for a book in one.
			const sid = seriesHolding(s.originKey, d);
			if (sid)
				d.prepare(
					`INSERT OR IGNORE INTO import_series (import_id, series_id, created) VALUES (?, ?, ?)`
				).run(id, sid.id, created ? 1 : 0);
			// Counted by the row itself, so a series or a commit that rolls back takes its
			// place in the count with it. The row starts at 0: only a preview starts.
			d.prepare(`UPDATE imports SET series_done = series_done + 1 WHERE id = ?`).run(id);
		},
		// The outcome's counts, once the series stand: a commit that failed brought none.
		committed: (batch) => {
			for (const { series: s, created } of batch) {
				if (!created) continue;
				for (const sh of s.shelves) shelves.add(sh);
				if (s.rating > 0) rated += 1;
			}
		}
	};
	const outcome = (): ImportOutcome => ({
		leftOut: [...leaveOut],
		shelves: [...shelves],
		rated,
		browsed: read.browsed,
		local: read.local,
		refused: read.damaged,
		...(read.unkeyed.length > 0 ? { unkeyed: read.unkeyed } : {}),
		noSource: read.sourcesNamed.filter((s) => !installedAtStart.has(s.id))
	});
	void runQueued(source, {
		covers,
		waiting: () => set(`UPDATE imports SET state = 'waiting' WHERE id = ?`)
	})
		.then(() => {
			set(
				`UPDATE imports SET state = 'done', finished_at = ?, outcome = ? WHERE id = ?`,
				Date.now(),
				JSON.stringify(outcome())
			);
			live.delete(id);
		})
		.catch((e: unknown) => {
			live.delete(id);
			console.error('[import] the backup failed:', e);
			set(
				`UPDATE imports SET state = 'failed', finished_at = ?, outcome = ? WHERE id = ?`,
				Date.now(),
				JSON.stringify(outcome())
			);
		});
	// The row says `running` from here, `waiting` when another job runs first,
	// and `running` again when its own job opens.
	return { started: true };
}

/** For a spec: wait until no import of a file is waiting or running. */
export async function settled(timeoutMs = 10_000): Promise<void> {
	const end = Date.now() + timeoutMs;
	while (Date.now() < end) {
		closeDeadImports();
		const n = getDb()
			.prepare(`SELECT COUNT(*) n FROM imports WHERE state IN ('waiting', 'running')`)
			.get() as { n: number };
		if (n.n === 0) return;
		await new Promise((r) => setTimeout(r, 20));
	}
	throw new Error('an import did not settle');
}

/** The import area's files, for a spec that checks nothing landed in the library. */
export const storedFiles = (): string[] => (existsSync(area()) ? readdirSync(area()) : []);
