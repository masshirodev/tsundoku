import type Database from 'better-sqlite3';
import { createHash, randomBytes } from 'node:crypto';
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync
} from 'node:fs';
import { readFile } from 'node:fs/promises';
import {
	AUTOMATIC,
	chosenAt,
	fromText,
	hostOf,
	isChosen,
	isPictureName,
	pictureNamesIn,
	type CoverChoice,
	type CoverOf,
	type CoverUndo
} from '../library/cover-pick.ts';
import {
	cutShort,
	PICTURE_BYTES,
	PICTURE_PIXELS,
	pictureHead,
	pictureOr,
	type PictureType
} from '../library/picture-bytes.ts';
import { kindFacts, type Kind } from '../library/kinds.ts';
import { namedPictures } from './backup.ts';
import { coverPicturesArea } from './data-dirs.ts';
import { getDb } from './db.ts';
import { edition } from './edition.ts';
import { join } from './fspath.ts';
import { openDatabases } from './library-file/databases.ts';
import { NotPublicError, publicFetch, readCapped, TooLargeError } from './net-guard.ts';
import { libraryWhere } from './visibility.ts';

/**
 * Pictures chosen as covers (doc/COVERS.md, "Keeping a picture"), and the
 * choice itself in the database.
 *
 * A kept picture is named by its content, so two series may share one and no id
 * is in its name. **Nothing that replaces or removes a choice deletes one**:
 * the UNDO that would bring it back lives in a page's memory. `sweepPictures`
 * does, and only one that nothing has named for a week.
 */

/** Whose cover a picture is chosen for: an id alone is given again once its row is gone. */
export type Owner = { what: 'series' | 'work'; id: number; made: number };

/** The longest side a picture is kept at: twice and more what any tile draws. */
export const KEPT_SIDE = 2_400;
/** How long one nothing names is kept. */
export const UNNAMED_MS = 7 * 24 * 60 * 60 * 1000;

const area = () => coverPicturesArea();
const pathOf = (name: string) => join(area(), name);
/** Where it says who a picture was brought for, and what it was: `<owner>-<name>`. */
const broughtDir = () => join(area(), '.brought');
/** Where the sweep says when it first found one that nothing names. */
const unnamedDir = () => join(area(), '.unnamed');

export const hasPicture = (name: string): boolean =>
	isPictureName(name) && existsSync(pathOf(name));

/** A kept picture, or null. The name is checked, so it can't climb out of the folder. */
export async function readPicture(name: string): Promise<Buffer | null> {
	return isPictureName(name) ? readFile(pathOf(name)).catch(() => null) : null;
}
export const pictureType = (name: string) => (name.endsWith('.png') ? 'image/png' : 'image/webp');

/**
 * sharp, loaded on first use (covers.ts and episode pictures share it). Here,
 * since this file is read by everything that moves a series, which the rest of
 * covers.ts would pull the whole server in with.
 */
export async function loadSharp() {
	// libvips warns about optional modules Arch ships unbuilt (openslide);
	// nothing tsundoku uses. Set before libvips starts.
	process.env.VIPS_WARNING ??= '0';
	return (await import('sharp')).default;
}

// ---- keeping one -----------------------------------------------------------------------

/** Why bytes were not kept: a web page, no picture, too many pixels, or cut short. */
export type NotKept = 'page' | 'not' | 'pixels' | 'broken';
export type Kept = {
	name: string;
	/** As it is kept, which is what the cut is worked out on. */
	width: number;
	height: number;
	/** What came: its type, its size upright, and its bytes. */
	came: { type: PictureType; width: number; height: number; bytes: number };
};

/** Writes bytes under the name of their content, in [dir]. Synchronous, so no sweep comes between. */
export function putPicture(bytes: Uint8Array, dir = area()): string {
	const head = pictureHead(bytes);
	if (head?.type !== 'webp' && head?.type !== 'png')
		throw new Error('a kept picture is WebP, or the PNG of a browser with no WebP encoder');
	const name = `${createHash('sha1').update(bytes).digest('hex')}.${head.type}`;
	const path = join(dir, name);
	if (!existsSync(path)) {
		mkdirSync(dir, { recursive: true });
		const partial = `${path}.${randomBytes(4).toString('hex')}.partial`;
		writeFileSync(partial, bytes);
		renameSync(partial, path);
	}
	return name;
}

/**
 * Keeps a picture from outside: never the bytes that came, but the same picture
 * made again, upright, its first frame, its long side bounded. That is also
 * what leaves a photo's place and camera behind.
 */
export async function keepPicture(bytes: Uint8Array): Promise<Kept | NotKept> {
	const head = pictureOr(bytes);
	if (typeof head === 'string') return head;
	if (cutShort(bytes, head.type)) return 'broken';
	const sharp = await loadSharp();
	let made: Buffer;
	let upright: { width: number; height: number };
	try {
		const img = sharp(Buffer.from(bytes), {
			failOn: 'error',
			animated: false,
			// The head is the file's word; this is the decoder's.
			limitInputPixels: PICTURE_PIXELS
		}).rotate();
		upright = (await img.metadata()).autoOrient;
		made = await img
			.resize({
				[upright.width >= upright.height ? 'width' : 'height']: KEPT_SIDE,
				withoutEnlargement: true
			})
			.webp({ quality: 88 })
			.toBuffer();
	} catch {
		return 'broken';
	}
	const size = pictureHead(made);
	if (!size) return 'broken';
	return {
		name: putPicture(made),
		width: size.width,
		height: size.height,
		came: { type: head.type, ...upright, bytes: bytes.byteLength }
	};
}

/**
 * Keeps a picture a library file holds, as it came: it was made by `keepPicture`
 * once, and made again it would be another one at every open. The file is
 * foreign all the same, so its head is read and it is decoded before it is
 * taken. Null when it isn't one.
 */
export async function adoptPicture(bytes: Uint8Array, dir = area()): Promise<string | null> {
	const head = pictureOr(bytes);
	if (typeof head === 'string' || (head.type !== 'webp' && head.type !== 'png')) return null;
	if (cutShort(bytes, head.type)) return null;
	const sharp = await loadSharp();
	const decodes = await sharp(Buffer.from(bytes), {
		failOn: 'error',
		limitInputPixels: PICTURE_PIXELS
	})
		.resize({ width: 8, withoutEnlargement: true })
		.webp()
		.toBuffer()
		.then(() => true)
		.catch(() => false);
	return decodes ? putPicture(bytes, dir) : null;
}

/**
 * Puts the pictures waiting in [from] that [named] has in their place, and
 * answers the ones that weren't there: those go again if what follows fails.
 */
export function takePictures(from: string, named: ReadonlySet<string>): string[] {
	const moved: string[] = [];
	if (!existsSync(from)) return moved;
	for (const name of readdirSync(from)) {
		if (!named.has(name) || hasPicture(name)) continue;
		mkdirSync(area(), { recursive: true });
		renameSync(join(from, name), pathOf(name));
		moved.push(pathOf(name));
	}
	return moved;
}

// ---- whose it is, until a save names it --------------------------------------------------

const broughtPath = (o: Owner, name: string) =>
	join(broughtDir(), `${o.what}-${o.id}-${o.made}-${name}`);

/** The part of a Work a cover was taken from: by when it was added too, as an id is given again. */
export type FromPart = { id: number; made: number };
/** A part that is gone: nobody can ask any more whether it was hidden, so its cover is drawn with reveal on alone. */
export const NOBODYS = -1;

/**
 * Says a picture was brought for this series (or Work), and what it was; for a
 * Work's, the part it was taken from too. Said again, its week starts again.
 */
export function bringFor(o: Owner, name: string, from: string, part: FromPart | null = null): void {
	mkdirSync(broughtDir(), { recursive: true });
	writeFileSync(broughtPath(o, name), part ? `${from}\n${part.id}\n${part.made}` : from);
}

/**
 * What a picture was when it was brought, and the part it was taken from, as it is
 * now: NOBODYS once the series under that id is no longer the one it was. No
 * trigger reaches this file, so the id in it is never given out unasked.
 */
export function brought(
	o: Owner,
	name: string,
	db: Database.Database = getDb()
): { from: string; part: number | null } | null {
	if (!hasPicture(name)) return null;
	let said: string[];
	try {
		// `fromText` has no line breaks.
		said = readFileSync(broughtPath(o, name), 'utf8').split('\n');
	} catch {
		return null;
	}
	const [from, part, made] = said;
	if (part === undefined) return { from, part: null };
	const there = db
		.prepare(`SELECT 1 FROM series WHERE id = ? AND added_at = ?`)
		.get(Number(part), Number(made));
	return { from, part: there ? Number(part) : NOBODYS };
}

export const broughtFrom = (o: Owner, name: string): string | null =>
	brought(o, name)?.from ?? null;

/** The series or the Work a viewer asks about, or null: one hidden with reveal off is none. */
export function seriesOwner(
	id: number,
	reveal: boolean,
	db: Database.Database = getDb()
): Owner | null {
	const s = db
		.prepare(
			`SELECT s.added_at AS made FROM series s JOIN roots r ON r.id = s.root_id
			WHERE s.id = ? AND s.reserve_at IS NULL AND ${libraryWhere(reveal)}`
		)
		.get(id) as { made: number } | undefined;
	return s ? { what: 'series', id, made: s.made } : null;
}

/**
 * Whether a picture may be shown, saved or put back for this owner: brought for
 * it, or named by it now. The name alone opens nobody else's.
 */
export function mayUse(o: Owner, name: string, db: Database.Database = getDb()): boolean {
	// A Work's can be a hidden part's: its own rule is `mayUseForWork` (works.ts).
	if (o.what !== 'series' || !hasPicture(name)) return false;
	if (broughtFrom(o, name) !== null) return true;
	return !!db
		.prepare(
			`SELECT 1 FROM series WHERE id = @id AND cover_picture = @name
			UNION ALL SELECT 1 FROM entries WHERE series_id = @id AND cover_picture = @name LIMIT 1`
		)
		.get({ id: o.id, name });
}

// ---- the upload ------------------------------------------------------------------------

/** One piece, under adapter-node's 512 KB a body (doc/IMPORT-BACKUP.md, "The upload"). */
export const PIECE_BYTES = 256 * 1024;
/** An upload with no piece for this long was left half way. */
const LEFT_MS = 2 * 60 * 1000;
/** Uploads held at once: each may be 20 MB of memory. */
const UPLOADS_MOST = 4;

type Upload = { owner: string; size: number; bytes: Uint8Array; got: number; at: number };
const uploads = new Map<string, Upload>();

export type PieceAnswer =
	| { state: 'more'; token: string }
	| { state: 'refused'; why: NotKept | 'big' | 'interrupted' }
	| { state: 'kept'; picture: Kept };

/** One piece of a picture, in order. Counted as it arrives: what its sender says of its size only bounds it. */
export async function receivePiece(
	o: Owner,
	head: { token: string | null; size: number; offset: number },
	piece: Uint8Array,
	now = Date.now()
): Promise<PieceAnswer> {
	for (const [token, u] of uploads) if (now - u.at > LEFT_MS) uploads.delete(token);
	const interrupted = { state: 'refused', why: 'interrupted' } as const;
	if (!Number.isSafeInteger(head.size) || head.size <= 0) return interrupted;
	if (head.size > PICTURE_BYTES) return { state: 'refused', why: 'big' };
	const owner = `${o.what}-${o.id}-${o.made}`;
	let token = head.token;
	let u = token ? uploads.get(token) : undefined;
	if (!u) {
		if (token || head.offset !== 0) return interrupted;
		if (uploads.size >= UPLOADS_MOST) uploads.delete(uploads.keys().next().value!);
		token = randomBytes(12).toString('hex');
		u = { owner, size: head.size, bytes: new Uint8Array(head.size), got: 0, at: now };
		uploads.set(token, u);
	}
	if (
		u.owner !== owner ||
		u.size !== head.size ||
		head.offset !== u.got ||
		piece.length === 0 ||
		piece.length > PIECE_BYTES ||
		u.got + piece.length > u.size
	) {
		uploads.delete(token!);
		return interrupted;
	}
	u.bytes.set(piece, u.got);
	u.got += piece.length;
	u.at = now;
	if (u.got < u.size) return { state: 'more', token: token! };
	uploads.delete(token!);
	const picture = await keepPicture(u.bytes);
	if (typeof picture === 'string') return { state: 'refused', why: picture };
	bringFor(o, picture.name, fromText('mine'));
	return { state: 'kept', picture };
}

export const dropUpload = (token: string): void => void uploads.delete(token);
/** How many are held, for the specs. */
export const uploadsHeld = (): number => uploads.size;

// ---- an address ------------------------------------------------------------------------

export type AddressAnswer =
	| { state: 'kept'; picture: Kept; host: string }
	| {
			state: 'refused';
			why: NotKept | 'big' | 'address' | 'local' | 'silent' | 'fetcher' | 'status';
			host: string | null;
			status?: number;
	  };

export const ADDRESS_MS = 20_000;

/**
 * The picture at an address the reader gave. On the internet only, every
 * redirect included (net-guard.ts), read to 20 MB as it arrives, the site's own
 * origin as the referrer, as a source's cover is asked for.
 */
export async function fetchPicture(
	o: Owner,
	address: string,
	timeoutMs = ADDRESS_MS
): Promise<AddressAnswer> {
	const url = address.trim();
	const host = hostOf(url);
	if (host === null) return { state: 'refused', why: 'address', host: null };
	const no = (why: Extract<AddressAnswer, { state: 'refused' }>['why'], status?: number) =>
		({ state: 'refused', why, host, ...(status ? { status } : {}) }) as const;
	let bytes: Buffer;
	try {
		const res = await publicFetch(url, {
			headers: {
				'user-agent':
					'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140 Safari/537.36',
				referer: `${new URL(url).origin}/`,
				accept: 'image/avif,image/webp,image/*,*/*;q=0.8'
			},
			signal: AbortSignal.timeout(timeoutMs)
		});
		if (!res.ok) {
			await res.body?.cancel().catch(() => {});
			return no('status', res.status);
		}
		bytes = await readCapped(res, PICTURE_BYTES);
	} catch (e) {
		if (e instanceof NotPublicError) return no('local');
		if (e instanceof TooLargeError) return no('big');
		// A tab with no fetcher asks with the browser's own fetch, which says
		// nothing of why a site refused it: only that it did, and at once.
		const timedOut = (e as Error).name === 'TimeoutError' || (e as Error).name === 'AbortError';
		return no(edition() !== 'self' && !timedOut ? 'fetcher' : 'silent');
	}
	const picture = await keepPicture(bytes);
	if (typeof picture === 'string') return no(picture);
	bringFor(o, picture.name, fromText('web', host));
	return { state: 'kept', picture, host };
}

// ---- the choice, in the database ----------------------------------------------------------

type ChoiceRow = {
	id: number;
	cover_entry: number | null;
	cover_page: number | null;
	cover_picture: string;
	cover_cut: number | null;
	cover_from: string;
	cover_set_at: number | null;
};

const choiceOf = (r: ChoiceRow): CoverChoice => ({
	entry: r.cover_picture !== '' || r.cover_page === null ? null : r.cover_entry,
	page: r.cover_picture !== '' || r.cover_entry === null ? null : r.cover_page,
	picture: r.cover_picture,
	cut: r.cover_cut,
	from: r.cover_from,
	at: r.cover_set_at
});

/**
 * The entry that holds the choice of the book or the volume [entry] is in. A
 * volume is a file, with no row of its own: its choice is on one of its
 * entries, the first when none has it, and is read by the file, so GROUP,
 * UNGROUP and a take-out, which move the file, leave it where it is.
 */
export function coverHolder(entry: number, db: Database.Database = getDb()): number | null {
	const e = db
		.prepare(
			`SELECT e.id, e.series_id, e.file, s.kind FROM entries e JOIN series s ON s.id = e.series_id WHERE e.id = ?`
		)
		.get(entry) as { id: number; series_id: number; file: string; kind: Kind } | undefined;
	if (!e) return null;
	if (kindFacts(e.kind).grouping !== 'volumes' || e.file === '') return e.id;
	return (
		db
			.prepare(
				`SELECT id FROM entries WHERE series_id = ? AND file = ?
				ORDER BY cover_picture = '', cover_set_at IS NULL, position, id LIMIT 1`
			)
			.get(e.series_id, e.file) as { id: number }
	).id;
}

/** What is chosen for a series' own cover, or for a book's or a volume's of it; null when that isn't there. */
export function readChoice(
	seriesId: number,
	of: CoverOf,
	db: Database.Database = getDb()
): CoverChoice | null {
	if (of === null) {
		const s = db
			.prepare(
				`SELECT id, cover_entry, cover_page, cover_picture, cover_cut, cover_from, cover_set_at
				FROM series WHERE id = ?`
			)
			.get(seriesId) as ChoiceRow | undefined;
		return s ? choiceOf(s) : null;
	}
	const holder = coverHolder(of, db);
	const e = db
		.prepare(
			`SELECT id, id AS cover_entry, cover_page, cover_picture, cover_cut, cover_from, cover_set_at
			FROM entries WHERE id = ? AND series_id = ?`
		)
		.get(holder, seriesId) as ChoiceRow | undefined;
	return e ? choiceOf(e) : null;
}

/** The books and volumes with a cover of their own chosen, by the entry that holds it. */
export function ownChoices(
	seriesId: number,
	db: Database.Database = getDb()
): Record<number, CoverChoice> {
	const rows = db
		.prepare(
			`SELECT id, id AS cover_entry, cover_page, cover_picture, cover_cut, cover_from, cover_set_at
			FROM entries WHERE series_id = ? AND (cover_picture != '' OR cover_page IS NOT NULL)`
		)
		.all(seriesId) as ChoiceRow[];
	return Object.fromEntries(rows.map((r) => [r.id, choiceOf(r)]));
}

/** Writes a choice. A book's page is its own, whatever entry the choice names. */
export function writeChoice(
	seriesId: number,
	of: CoverOf,
	c: CoverChoice,
	db: Database.Database = getDb()
): void {
	const rest = [c.page, c.picture, c.cut, c.from, c.at];
	const set = `cover_page = ?, cover_picture = ?, cover_cut = ?, cover_from = ?, cover_set_at = ?`;
	if (of === null)
		db.prepare(`UPDATE series SET cover_entry = ?, ${set} WHERE id = ?`).run(
			c.entry,
			...rest,
			seriesId
		);
	else
		db.prepare(`UPDATE entries SET ${set} WHERE id = ? AND series_id = ?`).run(
			...rest,
			coverHolder(of, db),
			seriesId
		);
}

/** The one book of a single: its tile and its series' are the same one, so both are set. */
export function singleBook(seriesId: number, db: Database.Database = getDb()): number | null {
	const kind = (
		db.prepare(`SELECT kind FROM series WHERE id = ?`).get(seriesId) as { kind: Kind } | undefined
	)?.kind;
	if (!kind || kindFacts(kind).grouping !== 'books') return null;
	const books = db
		.prepare(`SELECT id FROM entries WHERE series_id = ? AND shadowed = 0 AND matter = '' LIMIT 2`)
		.all(seriesId) as { id: number }[];
	return books.length === 1 ? books[0].id : null;
}

/** A book or a volume whose cover is its own to choose, in the order they are read. */
export type CoverPart = { entry: number; n: number; title: string };

/** A series of books' books, or a novel's volumes: none when there is one tile only. */
export function coverParts(seriesId: number, db: Database.Database = getDb()): CoverPart[] {
	const kind = (
		db.prepare(`SELECT kind FROM series WHERE id = ?`).get(seriesId) as { kind: Kind } | undefined
	)?.kind;
	const grouping = kind && kindFacts(kind).grouping;
	if (grouping !== 'books' && grouping !== 'volumes') return [];
	const rows = db
		.prepare(
			grouping === 'books'
				? `SELECT id AS entry, title FROM entries WHERE series_id = ? AND shadowed = 0 AND matter = ''
					ORDER BY position, id`
				: // A volume is a run of entries from one EPUB, headed by its book's title.
					`SELECT (SELECT x.id FROM entries x WHERE x.series_id = e.series_id AND x.file = e.file
						ORDER BY x.cover_picture = '', x.cover_set_at IS NULL, x.position, x.id LIMIT 1) AS entry,
						MAX(e.volume) AS title
					FROM entries e WHERE e.series_id = ? AND e.volume != '' AND e.file LIKE '%.epub' AND e.available = 1
					GROUP BY e.file ORDER BY MIN(e.position), MIN(e.id)`
		)
		.all(seriesId) as { entry: number; title: string }[];
	return rows.length < 2 ? [] : rows.map((r, i) => ({ ...r, n: i + 1 }));
}

/**
 * A series about to be a book or a volume of another (GROUP, a move, a fold of
 * editions): what was chosen for its tile is that book's own now, unless it has
 * one chosen later.
 */
export function coverToPart(db: Database.Database, seriesId: number, entry: number): void {
	const tile = readChoice(seriesId, null, db);
	const own = readChoice(seriesId, entry, db);
	if (!tile || !own || !isChosen(tile) || chosenAt(own) >= chosenAt(tile)) return;
	if (tile.picture !== '' || tile.entry === entry) writeChoice(seriesId, entry, tile, db);
}

/**
 * A series of one book or one volume has one tile (a take-out, UNFOLD): with
 * nothing chosen for the series it wears what was chosen for the book. A
 * volume's goes up whole, since nothing offers a cover of its own there.
 */
export function coverToSeries(db: Database.Database, seriesId: number): void {
	const tile = readChoice(seriesId, null, db);
	if (!tile || isChosen(tile) || coverParts(seriesId, db).length > 0) return;
	const holder = db
		.prepare(
			`SELECT id FROM entries WHERE series_id = ? AND shadowed = 0 AND matter = ''
				AND (cover_picture != '' OR cover_page IS NOT NULL) ORDER BY position, id LIMIT 1`
		)
		.get(seriesId) as { id: number } | undefined;
	if (!holder) return;
	const own = readChoice(seriesId, holder.id, db)!;
	writeChoice(seriesId, null, own, db);
	if (singleBook(seriesId, db) === null) writeChoice(seriesId, holder.id, AUTOMATIC, db);
}

/** The columns a choice is kept in, apart from the page: what a row that gives its cover up is blanked of. */
export const NO_PICTURE = {
	cover_picture: '',
	cover_cut: null,
	cover_from: '',
	cover_set_at: null
} as const;

/** Both pictures of every cover a save or an UNDO changed stay the series' own to put back, and for a week. */
export function holdPictures(o: Owner, covers: readonly CoverUndo[]): void {
	for (const u of covers)
		for (const c of [u.was, u.now]) if (hasPicture(c.picture)) bringFor(o, c.picture, c.from);
}

// ---- what names a picture, and the sweep ---------------------------------------------------

const ages = (dir: string) => {
	try {
		return readdirSync(dir).map((name) => ({ name, at: statSync(join(dir, name)).mtimeMs }));
	} catch {
		return [];
	}
};

/**
 * Takes the pictures nothing has named for a week. The first sweep that finds
 * one so only says when. One brought or replaced within the week stays with it,
 * and while a library opened from a file can be undone none goes: what that
 * UNDO would put back names its own. Synchronous, so no save comes between the
 * asking and the taking. Answers the names it took.
 */
export function sweepPictures(now = Date.now(), db: Database.Database = getDb()): string[] {
	// What a Work left when it ended goes after its week, not when the next one ends:
	// by SQLite's clock, which dated it.
	if (!db.readonly)
		db.prepare(
			`DELETE FROM works_ended WHERE ended_at < (CAST(strftime('%s', 'now') AS INTEGER) - 604800) * 1000`
		).run();
	const files = ages(area());
	// What a process that died half way through a write left.
	for (const f of files)
		if (f.name.endsWith('.partial') && now - f.at > UNNAMED_MS)
			rmSync(join(area(), f.name), { force: true });
	const kept = files.filter((f) => isPictureName(f.name));
	if (kept.length === 0) return [];
	const named = namedPictures(db);
	const since = new Map(ages(unnamedDir()).map((f) => [f.name, f.at]));
	const fresh = new Set<string>();
	for (const f of ages(broughtDir())) {
		const picture = pictureNamesIn(f.name)[0];
		if (now - f.at > UNNAMED_MS) rmSync(join(broughtDir(), f.name), { force: true });
		else if (picture) fresh.add(picture);
	}
	const undo = openDatabases().length > 0;
	const gone: string[] = [];
	for (const { name } of kept) {
		const mark = join(unnamedDir(), name);
		if (named.has(name)) {
			if (since.has(name)) rmSync(mark, { force: true });
			continue;
		}
		const at = since.get(name);
		if (at === undefined) {
			mkdirSync(unnamedDir(), { recursive: true });
			writeFileSync(mark, '');
		} else if (now - at > UNNAMED_MS && !fresh.has(name) && !undo) {
			rmSync(pathOf(name), { force: true });
			rmSync(mark, { force: true });
			gone.push(name);
		}
	}
	return gone;
}

let swept = 0;
/** The sweep with a save of covers, at most once an hour; the nightly backup runs it too. One that can't read what names them takes none. */
export function sweepNowAndThen(now = Date.now()): void {
	if (now - swept < 60 * 60 * 1000) return;
	swept = now;
	try {
		sweepPictures(now);
	} catch (e) {
		console.warn('[covers] the pictures were not swept:', e);
	}
}
