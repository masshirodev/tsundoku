import { existsSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { mkdir, readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, join } from './fspath.ts';
import type { ReadStream } from 'node:fs';
import { getDb } from './db.ts';
import { VISIBLE_SQL } from './visibility.ts';
import { manifest, readPage } from './pages/index.ts';
import { SAMPLE_PREFIX } from './pages/sample.ts';
import { readEpub } from './import/epub.ts';
import { coverImageOfPage, coverPages } from '../epub/epub.ts';
import { bookCoverVersion } from '../library/cover.ts';
import { cutBox, cutKey, fromText } from '../library/cover-pick.ts';
import { pictureOr } from '../library/picture-bytes.ts';
import {
	coverHolder,
	coverParts,
	loadSharp,
	readPicture,
	sweepNowAndThen
} from './series-covers.ts';

export { loadSharp };
import { listZip, readMember } from './zip.ts';
import { getSetting } from './settings.ts';
import { openingEdition } from '../library/editions.ts';
import { refillSeasonCovers, seasonCoverDir } from './books.ts';
import { linkCover } from './catalogue.ts';
import { workCoverOf } from './works.ts';
import { engineAuth } from './engine/auth.ts';
import { engineImageToken } from './engine/client.ts';
import { NotPublicError, publicFetch, readCapped, TooLargeError } from './net-guard.ts';
import { edition } from './edition.ts';
import { dataPaths } from './data-dirs.ts';
import { kindFacts, type Kind } from '../library/kinds.ts';
import { parseAnimeKey, parseKey } from '../library/downloads.ts';
import { serverFor } from './opds/servers.ts';
import { askServer, ServerAway } from './opds/client.ts';

/**
 * Covers (doc/COVERS.md). One thumbnail per series, made once and kept on the
 * library disk, from the first source that has one:
 *
 * 0. what the reader chose: a page, or a picture kept for it (series-covers.ts);
 *    nothing below ever takes its place;
 * 1. a cover the files carry: Hentoid's thumbnail, an EPUB's cover image;
 * 2. the source site's cover URL (Mihon's backup), fetched by
 *    `refreshCovers` -- never while a screen waits;
 * 3. the cover of the series' AniList entry, once it's linked
 *    (doc/LINKS.md), fetched by `refreshCovers` as the site's is;
 * 4. the first page of the first downloaded entry, cropped from the top to
 *    the tile's shape. Last, because a chapter's first page is so often a
 *    scanlator's credits, or a sliver of a webtoon strip.
 *
 * `series.cover_key` names what the thumbnail was made from, so a changed
 * source makes a new one and an unchanged one costs nothing; `cover_at` is
 * its version. `cover_file_key` is the key the file itself was made under,
 * written only beside the file: a key is fresh only while the two agree, so a
 * key that reached the row without its file is made again. A fetch that
 * failed is remembered in `cover_failed_at` and not tried again for a week,
 * and the next source down stands in meanwhile; a series just added is first
 * asked again a few times that day (`fetchNewCover`).
 */

export const THUMB_WIDTH = 400;
const RETRY_FAILED_MS = 7 * 24 * 3600_000;

/**
 * Whether a cover's fetch failed in this tab rather than at its site. A tab
 * with no fetcher asks with the browser's own fetch, which throws at once for
 * a site that refuses other pages, and so does one with no network: neither
 * says anything of the site, so neither may cost it a week (the next pass,
 * with a fetcher or the network back, asks again). A timeout, an address
 * that isn't public and a picture too big are the site's. A reader's own
 * OPDS server counts the same: `remoteSource` lets only a fetch that threw
 * reach here, and keeps the server's status, its sign-in refused and its
 * 15 s as the server's (`ServerAway.timedOut`). THIS PHONE asks
 * through the app's own client, and the self-hosted server through Node's, so
 * a throw there is the site's too (series-covers.ts tells the same apart for
 * a series' pictures).
 */
function refusedByTab(e: unknown): boolean {
	if (edition() !== 'web') return false;
	if (e instanceof NotPublicError || e instanceof TooLargeError) return false;
	const name = (e as Error | null)?.name;
	return name !== 'TimeoutError' && name !== 'AbortError';
}

export function coverDir(): string {
	return dataPaths().covers;
}

const thumbPath = (seriesId: number) => join(coverDir(), `${seriesId}.webp`);

type SeriesRow = {
	id: number;
	path: string;
	kind: Kind;
	cover_entry: number | null;
	cover_page: number | null;
	cover_picture: string;
	cover_cut: number | null;
	cover_url: string;
	cover_key: string;
	/** The key the file under the id was made under; null for one nobody stamped (migration 106). */
	cover_file_key: string | null;
	cover_at: number | null;
	cover_failed_at: number | null;
};
const SERIES_COLS = `id, path, kind, cover_entry, cover_page, cover_picture, cover_cut, cover_url, cover_key, cover_file_key, cover_at, cover_failed_at`;

/**
 * `crop`: cut to the tile's 2:2.9, for a page or a chosen picture rather than a
 * cover; at `cut` where the reader moved it, else where `cutBox` puts an
 * unmoved one.
 */
type Source = {
	key: string;
	read: () => Promise<Buffer | null>;
	crop?: boolean;
	cut?: number | null;
};

/** A page of an entry, as bytes. */
async function pageBytes(entry: number, page: number): Promise<Buffer | null> {
	const p = await readPage(entry, page, true);
	return p ? bytesOf(p.body) : null;
}

/** A book's or a volume's own choice. A page is cut as any page is. */
type Own = {
	id: number;
	cover_page: number | null;
	cover_picture: string;
	cover_cut: number | null;
};
const OWN_COLS = `cover_page, cover_picture, cover_cut`;

/** What was chosen for a book or a volume, as `prefix` names it; null when nothing was. */
function ownChoice(b: Own, prefix: string): Source | null {
	const { cover_picture: picture, cover_page: page, cover_cut: cut } = b;
	if (picture)
		return {
			key: `${prefix}:picture:${picture}${cutKey(cut)}`,
			crop: true,
			cut,
			read: () => readPicture(picture)
		};
	if (page === null) return null;
	return {
		key: `${prefix}:p${page}${cutKey(cut)}`,
		crop: true,
		cut,
		read: () => pageBytes(b.id, page)
	};
}

/** The choice of the volume in [file], on whichever of its entries holds it. */
const volumeChoice = (seriesId: number, file: string): Own | undefined =>
	getDb()
		.prepare(
			`SELECT id, ${OWN_COLS} FROM entries WHERE series_id = ? AND file = ? AND cover_picture != ''
			ORDER BY position, id LIMIT 1`
		)
		.get(seriesId, file) as Own | undefined;

async function bytesOf(body: Buffer | ReadStream): Promise<Buffer> {
	if (Buffer.isBuffer(body)) return body;
	const chunks: Buffer[] = [];
	for await (const c of body) chunks.push(c as Buffer);
	return Buffer.concat(chunks);
}

/** The cover file an entry's folder carries. */
function fileSource(s: SeriesRow): Source | null {
	if (!s.path || s.path.startsWith(SAMPLE_PREFIX)) return null;
	const own = getDb()
		.prepare(
			`SELECT file, cover_file FROM entries
			WHERE series_id = ? AND cover_file IS NOT NULL AND cover_file != '' AND available = 1
			ORDER BY position, id LIMIT 1`
		)
		.get(s.id) as { file: string; cover_file: string } | undefined;
	if (!own) return null;
	const path = join(s.path, own.file, own.cover_file);
	return { key: `file:${path}`, read: () => readFile(path).catch(() => null) };
}

/** A cover the files carry: an entry's own cover file, or an EPUB's cover. */
function ownSource(s: SeriesRow): Source | null {
	if (!s.path || s.path.startsWith(SAMPLE_PREFIX)) return null;
	const file = fileSource(s);
	if (file) return file;
	const first = firstEntry(s);
	if (!first) return null;
	// A text kind's EPUB carries its own cover (the medium, not the name).
	if (kindFacts(s.kind).medium === 'text' && /\.epub$/i.test(first.file)) {
		const path = join(s.path, first.file);
		// A volume's own cover is the one its series wears.
		const chosen = volumeChoice(s.id, first.file);
		const own = chosen && ownChoice(chosen, `volume:${chosen.id}`);
		if (own) return own;
		return {
			key: `epub:${path}`,
			read: () => epubCover(path)
		};
	}
	return null;
}

/**
 * An EPUB's cover image: the member its package names, else the image its
 * `Cover` page holds. Haibara's books have no manifest `cover-image`
 * and no `<meta name="cover">`, but each lists a Cover entry whose page is an
 * image alone, which `parsePackage` cannot see; the disk side can.
 */
async function epubCover(path: string): Promise<Buffer | null> {
	const { pkg, toc } = await readEpub(path);
	if (!pkg) return null;
	const { open } = await import('node:fs/promises');
	const fh = await open(path);
	try {
		const members = await listZip(fh, (await fh.stat()).size);
		const byName = new Map(members.map((m) => [m.name, m]));
		const read = async (name: string) => {
			const m = byName.get(name);
			return m ? readMember(fh, m) : null;
		};
		if (pkg.cover) {
			const named = await read(pkg.cover).catch(() => null);
			if (named) return named;
		}
		for (const page of coverPages(pkg, toc)) {
			const html = (await read(page).catch(() => null))?.toString('utf8');
			const image = html ? coverImageOfPage(html, page) : null;
			const bytes = image ? await read(image).catch(() => null) : null;
			if (bytes) return bytes;
		}
		return null;
	} finally {
		await fh.close();
	}
}

function firstEntry(s: SeriesRow): { id: number; file: string } | undefined {
	return getDb()
		.prepare(
			`SELECT id, file FROM entries WHERE series_id = ? AND available = 1 AND shadowed = 0
			ORDER BY position, id LIMIT 1`
		)
		.get(s.id) as { id: number; file: string } | undefined;
}

/** The first page of the first downloaded entry: the last resort. An episode has no pages. */
function pageSource(s: SeriesRow): Source | null {
	// Only a pages kind has a first page: not a text's, not a video's.
	if (!s.path || s.path.startsWith(SAMPLE_PREFIX) || kindFacts(s.kind).medium !== 'pages')
		return null;
	const first = firstEntry(s);
	if (!first) return null;
	return {
		key: `page:${first.id}:${first.file}`,
		crop: true,
		read: async () => {
			const page = await readPage(first.id, 0, true);
			return page ? bytesOf(page.body) : null;
		}
	};
}

/** What the reader chose as the series' cover: a kept picture, or a page of its own. */
function chosenSource(
	s: Pick<SeriesRow, 'cover_entry' | 'cover_page' | 'cover_picture' | 'cover_cut'>
): Source | null {
	const { cover_entry: entry, cover_page: page, cover_picture: picture, cover_cut: cut } = s;
	if (picture)
		return {
			key: `picture:${picture}${cutKey(cut)}`,
			crop: true,
			cut,
			read: () => readPicture(picture)
		};
	if (entry === null || page === null) return null;
	return {
		key: `chosen:${entry}:${page}${cutKey(cut)}`,
		crop: true,
		cut,
		read: () => pageBytes(entry, page)
	};
}

/**
 * A series of books (doujins grouped by the user) wears its first book's
 * cover: the page chosen for it, Hentoid's thumbnail, or its first page --
 * what the book's own tile shows in BOOKS.
 */
function firstBookSource(s: SeriesRow): Source | null {
	if (kindFacts(s.kind).grouping !== 'books') return null;
	const db = getDb();
	const books = db
		.prepare(
			`SELECT id, file, ${OWN_COLS}, cover_file FROM entries WHERE series_id = ? AND shadowed = 0 ORDER BY position, id`
		)
		.all(s.id) as (Own & { file: string; cover_file: string | null })[];
	if (books.length < 2) return null;
	const b = books[0];
	const chosen = ownChoice(b, `book:${b.id}`);
	if (chosen) return chosen;
	if (b.cover_file && s.path && !s.path.startsWith(SAMPLE_PREFIX)) {
		const path = join(s.path, b.file, b.cover_file);
		return { key: `book:${b.id}:${path}`, read: () => readFile(path).catch(() => null) };
	}
	if (!s.path || s.path.startsWith(SAMPLE_PREFIX)) return null;
	return {
		key: `book:${b.id}:p0`,
		crop: true,
		read: async () => {
			const p = await readPage(b.id, 0, true);
			return p ? bytesOf(p.body) : null;
		}
	};
}

/**
 * A book folded from several languages (doc/EDITIONS.md) wears the cover of
 * the edition it opens in: that edition's Hentoid thumbnail, or its first
 * page. Null when it opens in its own, base, edition: the usual chain covers it.
 */
function editionSource(s: SeriesRow): Source | null {
	// Editions fold single books (`foldEditions`, books.ts): a kind GROUP binds as books.
	if (kindFacts(s.kind).grouping !== 'books' || !s.path || s.path.startsWith(SAMPLE_PREFIX))
		return null;
	const db = getDb();
	const eds = db
		.prepare(
			`SELECT id, file, ${OWN_COLS}, cover_file, language, edition_of FROM entries WHERE series_id = ?
			AND (shadowed = 0 OR edition_of IS NOT NULL) AND language IS NOT NULL ORDER BY edition_of IS NOT NULL, id`
		)
		.all(s.id) as (Own & {
		file: string;
		cover_file: string | null;
		language: string;
		edition_of: number | null;
	})[];
	if (eds.length < 2 || !eds.some((e) => e.edition_of !== null)) return null;
	const own = db
		.prepare(`SELECT edition_lang, edition_read FROM series WHERE id = ?`)
		.get(s.id) as {
		edition_lang: string | null;
		edition_read: string | null;
	};
	const pick = openingEdition(
		eds.map((e) => ({
			entryId: e.id,
			language: e.language,
			rows: [],
			base: e.edition_of === null
		})),
		{ own: own.edition_lang, preferred: getSetting('edition_language'), lastRead: own.edition_read }
	);
	const e = eds.find((x) => x.id === pick.entryId)!;
	if (e.edition_of === null) return null;
	const chosen = ownChoice(e, `edition:${e.id}`);
	if (chosen) return chosen;
	if (e.cover_file) {
		const path = join(s.path, e.file, e.cover_file);
		return { key: `edition:${e.id}:${path}`, read: () => readFile(path).catch(() => null) };
	}
	return {
		key: `edition:${e.id}:p0`,
		crop: true,
		read: async () => {
			const p = await readPage(e.id, 0, true);
			return p ? bytesOf(p.body) : null;
		}
	};
}

/**
 * Where a series' cover comes from without a chosen page: what the page
 * menu's BACK TO AUTOMATIC would give. Only looks; reads nothing.
 */
export function automaticCover(
	seriesId: number
): 'book' | 'file' | 'url' | 'link' | 'page' | 'none' {
	const s = seriesRow(seriesId);
	if (!s) return 'none';
	if (firstBookSource(s)) return 'book';
	if (ownSource(s)) return 'file';
	// A site that refused stands aside for the link, as it does in refreshCover.
	if (remoteSource(s) && !(s.cover_failed_at !== null && linkSource(s))) return 'url';
	if (linkSource(s)) return 'link';
	if (pageSource(s)) return 'page';
	return 'none';
}

/**
 * Whether the thumbnail on the disk is the picture `key` names: the row wears
 * that key, the file under its id was made under it (`cover_file_key`, which
 * only `make` writes), and the file is there. A key copied onto a row without
 * its file (a move between rows) is not fresh, nor is a file nobody stamped.
 * Every step of `refreshCover` asks it before making anything, and
 * `linkTakesCover`, `siteStillWanted` and CHANGE COVER's NOW (`coverOptions`)
 * read it the same way.
 */
function fresh(
	s: Pick<SeriesRow, 'id' | 'cover_key' | 'cover_file_key' | 'cover_at'>,
	key: string
): boolean {
	return (
		s.cover_key === key &&
		s.cover_file_key === key &&
		s.cover_at !== null &&
		existsSync(thumbPath(s.id))
	);
}

/**
 * Whether a drawn picture is held for its site: no key recorded what the file
 * was made from (migration 106's anime, films and shows, a season put back from
 * a journal written before it), and the row has a site that may still answer.
 * Only a choice, the files or the site's own picture replace it: a site that
 * doesn't answer (a dead address, the engine not running) leaves it drawn, and
 * a later pass asks again, so neither the link's cover nor a first page takes
 * the place of a picture nobody proved wrong. A row with no site to ask isn't
 * held: nothing but its link could ever make it.
 */
function heldForSite(
	s: Pick<SeriesRow, 'id' | 'cover_file_key' | 'cover_at'>,
	site: Source | null
): boolean {
	return (
		site !== null && s.cover_file_key === null && s.cover_at !== null && existsSync(thumbPath(s.id))
	);
}

/**
 * Whether the pass a LINK starts (`refreshCovers({ ids, remote: true })`)
 * would draw the link's cover over what is drawn now, for LINKS' line: by
 * `refreshCover`'s order, true unless it stops before the link. It stops at a
 * choice, at an edition's, a first book's or the files' own source, at the
 * site's picture already drawn under its current address, and at a picture held
 * for its site (`heldForSite`), which only the site replaces. A site not drawn is
 * asked first only when its week is over (`RETRY_FAILED_MS`), and a site whose
 * cover never came most often fails again, so that case reads as the link's
 * too (doc/LINKS.md, "Covers"). Only looks, as `automaticCover` does: the cheap
 * readings first, so a series wearing its site's picture costs one row and a
 * stat, and the entries are asked only past them.
 */
export function linkTakesCover(seriesId: number): boolean {
	const s = seriesRow(seriesId);
	if (!s) return false;
	if (chosenSource(s)) return false;
	const site = remoteSource(s);
	if (site && (fresh(s, site.key) || heldForSite(s, site))) return false;
	return !(editionSource(s) || firstBookSource(s) || ownSource(s));
}

function seriesRow(id: number): SeriesRow | null {
	return (
		(getDb().prepare(`SELECT ${SERIES_COLS} FROM series WHERE id = ?`).get(id) as
			SeriesRow | undefined) ?? null
	);
}

/** Bring one series' cover up to date now, from the workstation's files only. */
export async function refreshSeriesCover(seriesId: number): Promise<CoverResult> {
	const s = seriesRow(seriesId);
	return s ? refreshCover(s, false) : 'none';
}

/**
 * After a save or an UNDO of covers: the series' own thumbnail, made from this
 * computer's files before the screen is drawn. Automatic again, and what that is
 * may be its site's or its link's: asked for behind the answer, as LINK does.
 * Books' and volumes' are made when a tile asks. A thumbnail that can't be made
 * leaves the choice, which the next pass tries again.
 */
export async function coversChanged(
	seriesId: number,
	covers: readonly { of: number | null }[]
): Promise<void> {
	if (covers.length === 0) return;
	// Where a picture stops being named, and where a tab's library, which no timer visits, is tidied.
	sweepNowAndThen();
	const made = await refreshSeriesCover(seriesId).catch(() => 'failed' as const);
	const s = seriesRow(seriesId);
	if (s && covers.some((c) => c.of === null) && !chosenSource(s) && made !== 'failed')
		void refreshCovers({ ids: [seriesId], remote: true }).catch(() => undefined);
}

/** A cover is a picture: a body past this is something else, and is not read to the end. */
const MAX_COVER_BYTES = 20 * 1024 * 1024;

/** How long the cover pass waits for a site's picture. */
const SITE_COVER_MS = 15_000;
/**
 * How long it waits for the engine's /image/ proxy: the engine-image route's
 * minute (src/routes/api/downloads/engine-image/[token]/+server.ts). The first
 * poster from a site behind a challenge (AnimePahe's image host) waits for the
 * solver, 20-45 s measured, so the site's 15 s lost every such cover to a
 * timeout, and a timeout costs the site its week (doc/COVERS.md, "Why an
 * anime's cover can fail").
 */
const ENGINE_COVER_MS = 60_000;

/**
 * An abort after `ms`, with the name `AbortSignal.timeout` gives it, so
 * `refusedByTab` reads it as the site's. Cleared once the picture is read
 * rather than left to run its minute, and unref'd so a wait never keeps a
 * script alive.
 */
function deadline(ms: number): { signal: AbortSignal; clear: () => void } {
	const ctl = new AbortController();
	const timer = setTimeout(
		() => ctl.abort(new DOMException('The cover took too long', 'TimeoutError')),
		ms
	);
	timer.unref?.();
	return { signal: ctl.signal, clear: () => clearTimeout(timer) };
}

/**
 * The site's cover, at the series' `cover_url`. `forgotten`: the last read was
 * the engine answering 404 for one of its own /image/ addresses, a token it
 * forgot when it restarted, which only asking the series' source renews
 * (`askedAgain`, read by the pass alone). At tsundoku-engine `7933d34` that
 * 404 is also a token it still holds whose poster it could not fetch, which
 * the ask can't revive (doc/COVERS.md, "What it costs").
 */
function remoteSource(s: SeriesRow): (Source & { forgotten: () => boolean }) | null {
	if (!/^https?:\/\//.test(s.cover_url)) return null;
	const url = s.cover_url.replace(/#.*$/, '');
	let forgotten = false;
	return {
		key: `url:${url}`,
		forgotten: () => forgotten,
		read: async () => {
			forgotten = false;
			// The host alone: an engine's address carries its token in the path,
			// and a server's can carry its key.
			const said = (what: string) =>
				console.log(`covers: series ${s.id}: ${new URL(url).host} ${what}`);
			// A cover on a server of the reader's own carries its sign-in, and
			// goes only to that server (opds/client.ts).
			const server = serverFor(url);
			if (server) {
				let res: Response;
				try {
					res = await askServer(server, url, {
						accept: 'image/avif,image/webp,image/*,*/*;q=0.8',
						timeoutMs: 15_000
					});
				} catch (e) {
					const timedOut = e instanceof ServerAway && e.timedOut;
					said(
						`failed: ${(e as Error | null)?.name ?? 'Error'}${timedOut ? ' (no answer in 15 s)' : ''}`
					);
					// A fetch that threw (no network, no fetcher, the fetcher refusing
					// the reader's own network) goes on to make(), which tells a tab's
					// refusal from the server's as it does for any site (`refusedByTab`).
					// The server's own say is the server's: its sign-in refused, an
					// address not its own, and its 15 s.
					if (e instanceof ServerAway && !e.timedOut) throw e;
					return null;
				}
				if (!res.ok) {
					said(`answered ${res.status}`);
					await res.body?.cancel().catch(() => undefined);
					return null;
				}
				// Returned, not awaited here: a picture too big reaches make() as the server's.
				return readCapped(res, MAX_COVER_BYTES);
			}
			// Sites that guard their images against hotlinking accept their own
			// origin as the referrer.
			const origin = new URL(url).origin;
			// An engine cover needs its token; any other site gets nothing.
			const auth = engineAuth(url);
			// The engine is on the workstation by design. Any other address came
			// from a source (a backup, a plugin), and stays on the internet.
			const get = auth.authorization ? fetch : publicFetch;
			const wait = deadline(auth.authorization ? ENGINE_COVER_MS : SITE_COVER_MS);
			try {
				const res = await get(url, {
					headers: {
						'user-agent':
							'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140 Safari/537.36',
						referer: `${origin}/`,
						accept: 'image/avif,image/webp,image/*,*/*;q=0.8',
						...auth
					},
					signal: wait.signal
				});
				if (!res.ok) {
					// The engine's 404 is a token it forgot (a restart), or at `7933d34` a
					// poster it could not fetch, which nothing here tells apart: asking the
					// same address again can't help, but the pass may ask the source to
					// renew it. A site's own /image/ path is the site's, and so is its 404.
					forgotten = res.status === 404 && engineImageToken(url) !== null;
					said(`answered ${res.status}`);
					await res.body?.cancel().catch(() => undefined);
					return null;
				}
				return await readCapped(res, MAX_COVER_BYTES);
			} catch (e) {
				said(`failed: ${(e as Error | null)?.name ?? 'Error'}`);
				throw e;
			} finally {
				wait.clear();
			}
		}
	};
}

// ---- what a series has to choose from ------------------------------------------------

/** One it has (doc/COVERS.md, "The four ways"): a cover this series really has, by a key of its own. */
export type CoverOption = {
	key: string;
	/** What it is, as a kept picture says it (`coverFrom`). */
	from: string;
	/** It is what the tile shows now. */
	now: boolean;
};

type Offered = { key: string; from: string; source: Source };

function offeredOf(seriesId: number, of: number | null, sourceName: string): Offered[] {
	const s = seriesRow(seriesId);
	if (!s) return [];
	const medium = kindFacts(s.kind).medium;
	const here = s.path !== '' && !s.path.startsWith(SAMPLE_PREFIX);
	const out: Offered[] = [];
	const add = (key: string, from: string, source: Source | null) => {
		if (source) out.push({ key, from, source });
	};
	const row = getDb().prepare(
		`SELECT id, file, label, cover_file FROM entries WHERE id = ? AND series_id = ? AND available = 1`
	);
	type Row = { id: number; file: string; label: string; cover_file: string | null };
	/** A book's own: the cover its files carry, else its first page. */
	const book = (entry: number, name: string) => {
		const e = row.get(entry, seriesId) as Row | undefined;
		if (!e) return;
		if (e.cover_file && here) {
			const path = join(s.path, e.file, e.cover_file);
			add(`book-${e.id}`, fromText('files', name), {
				key: `book:${e.id}:${path}`,
				read: () => readFile(path).catch(() => null)
			});
		} else
			add(`book-${e.id}`, fromText('first', name), {
				key: `book:${e.id}:p0`,
				read: () => pageBytes(e.id, 0)
			});
	};
	const epub = (entry: number, name: string) => {
		const e = row.get(entry, seriesId) as Row | undefined;
		if (!e || !here || !/\.epub$/i.test(e.file)) return;
		const path = join(s.path, e.file);
		add(`epub-${e.id}`, fromText('epub', name), {
			key: `epub:${path}`,
			read: () => epubCover(path).catch(() => null)
		});
	};
	const parts = coverParts(seriesId);
	if (of !== null) {
		const part = parts.find((p) => p.entry === coverHolder(of));
		if (part) (medium === 'text' ? epub : book)(part.entry, partName(medium, part.n));
		return out;
	}
	add('source', fromText('source', sourceName), remoteSource(s));
	const link = linkSource(s);
	add('link', fromText('link', link?.key.startsWith('link:tmdb') ? 'TMDB' : 'ANILIST'), link);
	const first = firstEntry(s);
	if (parts.length > 0)
		for (const p of parts) (medium === 'text' ? epub : book)(p.entry, partName(medium, p.n));
	else if (medium === 'text') {
		if (first) epub(first.id, '');
	} else {
		const file = fileSource(s);
		add('file', fromText('files'), file);
		const label = first && (row.get(first.id, seriesId) as Row | undefined)?.label;
		add('first', fromText('first', label?.toUpperCase() ?? ''), pageSource(s));
	}
	return out;
}

const partName = (medium: string, n: number) => `${medium === 'text' ? 'VOL.' : 'BOOK'} ${n}`;

export function coverOptions(
	seriesId: number,
	of: number | null,
	sourceName: string
): CoverOption[] {
	const s = seriesRow(seriesId);
	return offeredOf(seriesId, of, sourceName).map(({ key, from, source }) => ({
		key,
		from,
		// NOW only where the drawn file is that source's picture, not a key alone.
		now: of === null && !!s && fresh(s, source.key)
	}));
}

/** One of them, read now: from its site, its catalogue or the files. Null when it didn't come. */
export async function readOption(
	seriesId: number,
	of: number | null,
	key: string,
	sourceName: string
): Promise<{ from: string; bytes: Buffer } | null> {
	const one = offeredOf(seriesId, of, sourceName).find((o) => o.key === key);
	const bytes = one ? await one.source.read().catch(() => null) : null;
	return one && bytes ? { from: one.from, bytes } : null;
}

/** One of them as the tile it would be. A picture from a site is told by its bytes first. */
export async function optionTile(
	seriesId: number,
	of: number | null,
	key: string
): Promise<Buffer | null> {
	const one = await readOption(seriesId, of, key, '');
	if (!one || typeof pictureOr(one.bytes) === 'string') return null;
	return thumbnail(one.bytes, true).catch(() => null);
}

/** The linked entry's cover: AniList's, or a film's or a show's TMDB poster (doc/LINKS.md). */
function linkSource(s: SeriesRow): Source | null {
	const l = linkCover(s.id);
	if (!l) return null;
	return {
		key: `link:${l.provider}:${l.id}`,
		read: async () => {
			const res = await fetch(l.url, {
				headers: { accept: 'image/avif,image/webp,image/*,*/*;q=0.8' },
				signal: AbortSignal.timeout(15_000)
			});
			return res.ok ? readCapped(res, MAX_COVER_BYTES) : null;
		}
	};
}

/**
 * A cover's bytes as the thumbnail every screen uses: 400px wide, WebP. A page
 * or a chosen picture is cut to the tile's 2:2.9 by `cutBox`, which the edit
 * page draws its tile with: unmoved, from a tall one's top, so a webtoon strip
 * shows its first panel rather than a sliver.
 */
export async function thumbnail(
	input: Buffer,
	crop = false,
	cut: number | null = null
): Promise<Buffer> {
	const s = await loadSharp();
	const img = s(input, { failOn: 'none', animated: false }).rotate();
	if (crop) {
		const { width, height } = (await img.metadata()).autoOrient;
		img
			.extract(cutBox(width, height, cut))
			.resize({ width: THUMB_WIDTH, height: Math.round((THUMB_WIDTH * 2.9) / 2), fit: 'fill' });
	} else img.resize({ width: THUMB_WIDTH, withoutEnlargement: true });
	return img.webp({ quality: 78 }).toBuffer();
}

/** Two writers of one cover at once each have a file of their own until it is whole. */
let writes = 0;
async function writePartial(final: string, bytes: Buffer): Promise<string> {
	await mkdir(dirname(final), { recursive: true });
	const partial = `${final}.${process.pid}-${++writes}.partial`;
	await writeFile(partial, bytes);
	return partial;
}

/**
 * What is chosen for a series now, its first book's choice included, or null
 * when the series is gone: a thumbnail begun before another choice is not
 * written over it.
 */
function choiceNow(id: number): string | null {
	const s = seriesRow(id);
	if (!s) return null;
	const worn = chosenSource(s) ?? editionSource(s) ?? firstBookSource(s) ?? ownSource(s);
	return worn?.key ?? '';
}

export type CoverResult = 'made' | 'kept' | 'none' | 'failed';

/**
 * A series whose cover is the engine's /image/ address after the engine forgot
 * its token (a restart, or its 4,096 kept tokens passed): its source asked for
 * the poster again, as ADD asked it, and the series' site read afresh. An anime
 * is asked by its key (`animeCoverAgain`), a manga added from BROWSE by the url
 * ADD kept, memo and all (`mangaCoverAgain`). The engine makes a poster's token
 * from the source, the title and the poster's address, so the ask most often
 * hands back the same address, alive again; a changed title or poster hands back
 * a new one, written over the old. Null where there is nothing to try: a key no
 * Aniyomi or Mihon source reads (a folder's, Hentoid's, none), a source that
 * gives no poster, or an ask that fails (the engine down, the extension gone,
 * the source no longer listing it), which leaves the old address and costs what
 * the 404 costs, the week. The address changes only if it is still the dead
 * one, so a choice or an edit meanwhile stands. When it is no longer the dead
 * one (another pass asked first and wrote the new address, or an edit came in
 * between), the address the row holds now is the one read: this pass draws
 * it, under that address's key, rather than count a failure over a cover
 * another pass made.
 */
async function askedAgain(s: SeriesRow): Promise<Source | null> {
	const db = getDb();
	const key =
		(
			db.prepare(`SELECT origin_key FROM series WHERE id = ?`).get(s.id) as
				{ origin_key: string | null } | undefined
		)?.origin_key ?? null;
	if (!key) return null;
	// Told apart by the families' own key parsers, never by the series' kind.
	const anime = parseAnimeKey(key) !== null;
	if (!anime && parseKey(key) === null) return null;
	const said = (what: string) =>
		console.log(`covers: series ${s.id}: ${new URL(s.cover_url).host} forgot its picture; ${what}`);
	let again: string | undefined;
	try {
		// Imported here, not above: anime-source.ts and backend.ts import this
		// file for ADD's `fetchNewCover`, and only a forgotten token needs them back.
		if (anime) {
			const { animeCoverAgain } = await import('./engine/anime-source.ts');
			again = await animeCoverAgain(key);
		} else {
			const { mangaCoverAgain } = await import('./engine/backend.ts');
			again = await mangaCoverAgain(s.id);
		}
	} catch (e) {
		said(`its source failed: ${(e as Error | null)?.name ?? 'Error'}`);
		return null;
	}
	if (!again) {
		said('its source gave none');
		return null;
	}
	if (again !== s.cover_url) {
		const moved = db
			.prepare(`UPDATE series SET cover_url = ? WHERE id = ? AND cover_url = ?`)
			.run(again, s.id, s.cover_url).changes;
		if (!moved) {
			// The row is gone, or holds another address: most often another pass
			// asked the same 404 a moment before and wrote what its source gave.
			// That address is read as it stands, so this pass draws it too rather
			// than stamp a failure over the cover the other pass made.
			const row = seriesRow(s.id);
			const site = row ? remoteSource(row) : null;
			if (site) said('it holds a new one already');
			return site;
		}
		said('its source gave a new one');
	} else said('its source gave it again');
	// Read again: `make` writes the key of the address it reads, the new one's.
	const row = seriesRow(s.id);
	return row ? remoteSource(row) : null;
}

/**
 * Bring one series' thumbnail up to date. `remote`: may ask the source site.
 * `pastTheWeek`: may ask it inside the week a failure set (`fetchNewCover`'s
 * tries alone).
 */
export async function refreshCover(
	{ id }: Pick<SeriesRow, 'id'>,
	remote: boolean,
	now = Date.now(),
	pastTheWeek = false
): Promise<CoverResult> {
	const db = getDb();
	// Read here, not by the pass that listed it: a site's turn can be minutes later.
	const s = seriesRow(id);
	if (!s) return 'none';
	// Never the same version twice, or a browser keeps the cover before. The file
	// was just renamed into place, and its stamp says what it holds.
	const set = db.prepare(
		`UPDATE series SET cover_key = ?, cover_file_key = ?, cover_at = MAX(?, COALESCE(cover_at, 0) + 1)
		WHERE id = ?`
	);
	const chosen = chosenSource(s);
	const wanted = choiceNow(s.id);
	/** Another was chosen while this one was read: what is drawn now is that one's. */
	let late = false;
	/** The last `make` that failed was refused by this tab, not by its site (`refusedByTab`). */
	let refusedHere = false;
	const make = async (source: Source): Promise<boolean> => {
		if (fresh(s, source.key)) return true;
		refusedHere = false;
		const bytes = await source.read().catch((e: unknown) => {
			refusedHere = refusedByTab(e);
			return null;
		});
		if (!bytes) return false;
		try {
			const thumb = await thumbnail(bytes, source.crop, source.cut);
			const partial = await writePartial(thumbPath(s.id), thumb);
			// Gone while its cover was fetched (UNDO right after ADD): a file
			// under its id would be the next series' cover, since ids are reused.
			// Or another was chosen meanwhile, which draws its own. From the
			// asking to the row nothing is awaited.
			if (wanted === null || choiceNow(s.id) !== wanted) {
				rmSync(partial, { force: true });
				return (late = true);
			}
			renameSync(partial, thumbPath(s.id));
			set.run(source.key, source.key, now, s.id);
		} catch {
			return false;
		}
		return true;
	};

	// The reader's choice. One that can't be made now (its chapter isn't on the
	// disk, its drive isn't mounted) leaves the tile as it is: nothing below may
	// take its place. Only a series with no tile at all gets a stand-in.
	if (chosen) {
		if (fresh(s, chosen.key)) return 'kept';
		if (await make(chosen)) return late ? 'kept' : 'made';
		if (s.cover_at !== null && existsSync(thumbPath(s.id))) return 'kept';
	}
	// Then a folded book's opening edition, then a series of books' first book, then the rest.
	for (const source of [editionSource(s), firstBookSource(s)]) {
		if (!source) continue;
		if (fresh(s, source.key)) return 'kept';
		if (await make(source)) return late ? 'kept' : 'made';
	}
	const own = ownSource(s);
	if (own) {
		if (fresh(s, own.key)) return 'kept';
		if (await make(own)) return late ? 'kept' : 'made';
	}
	const site = remoteSource(s);
	// Read before the site is asked: a picture nobody stamped waits for its site alone.
	const held = heldForSite(s, site);
	let refused = false;
	if (site) {
		if (fresh(s, site.key)) return 'kept';
		const due =
			pastTheWeek || s.cover_failed_at === null || now - s.cover_failed_at >= RETRY_FAILED_MS;
		if (remote && due) {
			const made = async (source: Source): Promise<CoverResult | null> => {
				if (!(await make(source))) return null;
				if (late) return 'kept';
				db.prepare(`UPDATE series SET cover_failed_at = NULL WHERE id = ?`).run(s.id);
				return 'made';
			};
			const first = await made(site);
			if (first) return first;
			// Once, never again for the new address: a second 404 is a failure as any.
			const again = site.forgotten() ? await askedAgain(s) : null;
			const second = again ? await made(again) : null;
			if (second) return second;
			refused = true;
			// Remembered, so a scan doesn't ask a refusing site again for a week.
			if (!refusedHere)
				db.prepare(`UPDATE series SET cover_failed_at = ? WHERE id = ?`).run(now, s.id);
		}
	}
	// The site didn't answer, or wasn't asked: the drawn picture stays as it is, key
	// and all, and the next pass that may ask asks again.
	if (held) return refused ? 'failed' : 'kept';
	const linked = linkSource(s);
	if (linked) {
		if (fresh(s, linked.key)) return 'kept';
		if (remote && (await make(linked))) return late ? 'kept' : 'made';
	}
	const page = pageSource(s);
	if (page) {
		if (fresh(s, page.key)) return site && remote ? 'failed' : 'kept';
		if (await make(page)) return late ? 'kept' : 'made';
	}
	// Nothing can be made: a key goes. Its file goes with it only when it is that
	// key's picture (or isn't there); one made under another key, or stamped by
	// nobody, is kept drawn with no key, as a take-out leaves it, for a pass that
	// can make it.
	if (s.cover_key !== '' && choiceNow(s.id) === wanted) {
		if (s.cover_file_key === s.cover_key || !existsSync(thumbPath(s.id))) {
			db.prepare(`UPDATE series SET cover_key = '', cover_at = NULL WHERE id = ?`).run(s.id);
			await unlink(thumbPath(s.id)).catch(() => undefined);
		} else db.prepare(`UPDATE series SET cover_key = '' WHERE id = ?`).run(s.id);
	}
	return site && remote ? 'failed' : 'none';
}

/**
 * Every series' cover, brought up to date: after an import, or by hand
 * (`yarn run covers`). Local covers first, then remote ones, a few at a time
 * so the source sites see a reader, not a crawler.
 */
export async function refreshCovers(
	opts: {
		ids?: number[];
		remote?: boolean;
		now?: number;
		progress?: (r: CoverResult) => void;
		/** Ask a site inside its week (`refreshCover`): a new series' own tries, never a pass. */
		pastTheWeek?: boolean;
	} = {}
): Promise<Record<CoverResult, number>> {
	const db = getDb();
	const where = opts.ids ? `WHERE id IN (${opts.ids.map(Number).join(',') || 'NULL'})` : '';
	const rows = db
		.prepare(`SELECT ${SERIES_COLS} FROM series ${where} ORDER BY id`)
		.all() as SeriesRow[];
	const counts: Record<CoverResult, number> = { made: 0, kept: 0, none: 0, failed: 0 };
	const tally = (r: CoverResult) => {
		counts[r] += 1;
		opts.progress?.(r);
	};
	const remote = opts.remote ?? true;
	const needsRemote: SeriesRow[] = [];
	for (const s of rows) {
		if (
			!chosenSource(s) &&
			!firstBookSource(s) &&
			!ownSource(s) &&
			remote &&
			(remoteSource(s) || linkSource(s))
		)
			needsRemote.push(s);
		else tally(await refreshCover(s, false, opts.now));
	}
	let next = 0;
	const worker = async () => {
		while (next < needsRemote.length)
			tally(await refreshCover(needsRemote[next++], true, opts.now, opts.pastTheWeek));
	};
	await Promise.all([worker(), worker(), worker()]);
	await sweepVolumeCovers();
	// The whole library's pass alone: each show lacking one has its merge's record read.
	if (!opts.ids) refillSeasonCovers((file) => existsSync(join(seasonCoverDir(), file)));
	sweepSeasonCovers();
	return counts;
}

/** How long a screen waits for the cover of a series just added: most are there in a tenth of it. */
const COVER_WAIT_MS = 800;
/** The series just added whose covers are being fetched, each until its pass ends. */
const coming = new Map<number, Promise<void>>();

/**
 * When a new series' cover is asked again after its site failed, each wait
 * from the end of the try before. One bad answer at ADD would otherwise cost
 * the series a week; four in about 71 minutes, and then the week, still
 * leaves a refusing site alone.
 */
const NEW_COVER_RETRIES_MS = [60_000, 600_000, 3_600_000];
/**
 * Each new series' tries, by id: one ladder a series, the latest ADD's, so an
 * UNDO and a second ADD don't ask twice. Kept in memory, so a restart drops
 * what is left (doc/COVERS.md, "Limits"): a column would need a migration,
 * and `added_at` can't tell a series just added from an import's old date.
 */
const ladders = new Map<number, { timer?: ReturnType<typeof setTimeout> }>();

/**
 * The cover of a series just added, fetched off the request so ADD answers at
 * once. The screen ADD leads to is asked for a moment later, before the cover is
 * there: `coverComing` is how it knows one is on its way. A site that fails is
 * asked again by `NEW_COVER_RETRIES_MS`, past its week, and the screen doesn't
 * wait for those: a cover one makes shows on the next visit.
 */
export function fetchNewCover(seriesId: number): void {
	clearTimeout(ladders.get(seriesId)?.timer);
	const ladder = {};
	ladders.set(seriesId, ladder);
	const pass: Promise<void> = refreshCovers({ ids: [seriesId], remote: true })
		.then(
			() => climb(seriesId, ladder, 0),
			(e: unknown) => {
				console.error('covers: a new series’ cover failed', e);
				climb(seriesId, ladder, 0);
			}
		)
		.finally(() => {
			if (coming.get(seriesId) === pass) coming.delete(seriesId);
		});
	coming.set(seriesId, pass);
}

/**
 * Whether a new series' tries still have the site's cover to ask for, read
 * afresh: not for a series gone (UNDO), nor for one whose own source comes
 * before the site's (a choice, a book's or the files' cover, which a pass
 * makes without asking), nor once the thumbnail is the site's. A first page or
 * a link's cover made meanwhile is a stand-in, not the cover wanted, so the
 * tries go on over it; the counts a pass returns can't tell, since a try that
 * makes the stand-in counts `made`.
 */
function siteStillWanted(seriesId: number): boolean {
	const s = seriesRow(seriesId);
	if (!s) return false;
	if (chosenSource(s) || editionSource(s) || firstBookSource(s) || ownSource(s)) return false;
	const site = remoteSource(s);
	// The site's picture is the file only when the file was made under its key.
	return site !== null && !fresh(s, site.key);
}

/** After a new series' try: the next one while its site's cover is still wanted and a rung is left. */
function climb(
	seriesId: number,
	ladder: { timer?: ReturnType<typeof setTimeout> },
	rung: number
): void {
	// A later ADD of the same series took over.
	if (ladders.get(seriesId) !== ladder) return;
	const wait = NEW_COVER_RETRIES_MS[rung];
	if (wait === undefined || !siteStillWanted(seriesId)) {
		ladders.delete(seriesId);
		return;
	}
	ladder.timer = setTimeout(() => {
		if (ladders.get(seriesId) !== ladder) return;
		refreshCovers({ ids: [seriesId], remote: true, pastTheWeek: true }).then(
			() => climb(seriesId, ladder, rung + 1),
			(e: unknown) => {
				console.error('covers: a new series’ cover failed again', e);
				climb(seriesId, ladder, rung + 1);
			}
		);
	}, wait);
	// Node's would keep a script alive for an hour; a tab's worker has no unref.
	ladder.timer.unref?.();
}

/** Every new series' tries, dropped: a test's world ends long before an hour does. */
export function stopNewCoverTries(): void {
	for (const { timer } of ladders.values()) clearTimeout(timer);
	ladders.clear();
}

/**
 * Wait a moment for the covers on their way, of one series or of them all. True
 * when one still is: the screen looks again (`lookAgain`, src/lib/look-again.svelte.ts).
 */
export async function coverComing(seriesId?: number, waitMs = COVER_WAIT_MS): Promise<boolean> {
	const passes =
		seriesId === undefined
			? [...coming.values()]
			: [coming.get(seriesId)].filter((p) => p !== undefined);
	if (!passes.length) return false;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const late = new Promise<true>((done) => (timer = setTimeout(() => done(true), waitMs)));
	const still = await Promise.race([Promise.all(passes).then(() => false), late]);
	clearTimeout(timer);
	return still;
}

/** A visible series' thumbnail, or null. */
export async function readCover(
	seriesId: number,
	reveal: boolean
): Promise<{ body: Buffer; at: number } | null> {
	const row = getDb()
		.prepare(
			`SELECT s.cover_at FROM series s JOIN roots r ON r.id = s.root_id
			WHERE s.id = ? AND s.cover_at IS NOT NULL AND (? OR ${VISIBLE_SQL})`
		)
		.get(seriesId, reveal ? 1 : 0) as { cover_at: number } | undefined;
	if (!row) return null;
	try {
		const path = thumbPath(seriesId);
		await stat(path);
		return { body: await readFile(path), at: row.cover_at };
	} catch {
		return null;
	}
}

// ---- books ---------------------------------------------------------------------

/**
 * A book's own cover, for its tile in a series of books (doc/COVERS.md,
 * "Books"): the page the user chose (`cover_page`), else the cover file its
 * folder carries (Hentoid's thumbnail), else its first page. Made on first ask
 * and kept beside the series' covers, named by what it was made from, so a
 * new choice makes a new one.
 */
export async function readBookCover(
	entryId: number,
	reveal: boolean
): Promise<{ body: Buffer; version: string } | null> {
	const row = getDb()
		.prepare(
			`SELECT e.id, e.cover_page, e.cover_picture, e.cover_cut, e.cover_file, e.file, s.path FROM entries e
			JOIN series s ON s.id = e.series_id JOIN roots r ON r.id = s.root_id
			WHERE e.id = ? AND (e.available = 1 OR e.cover_picture != '') AND (? OR ${VISIBLE_SQL})`
		)
		.get(entryId, reveal ? 1 : 0) as
		(Own & { cover_file: string | null; file: string; path: string }) | undefined;
	if (!row) return null;
	const version = bookCoverVersion({
		page: row.cover_page,
		picture: row.cover_picture,
		cut: row.cover_cut
	});
	const chosen = ownChoice(row, 'book');
	const key = createHash('sha1')
		.update(`${chosen?.key ?? ''}|${row.cover_file ?? ''}|${row.path}|${row.file}`)
		.digest('hex')
		.slice(0, 12);
	const dir = join(coverDir(), 'books');
	const path = join(dir, `${entryId}-${key}.webp`);
	try {
		return { body: await readFile(path), version };
	} catch {
		// Not made yet, or made from something else: made below.
	}
	let made: Buffer | null = null;
	/** The automatic one stands in for a choice that can't be read now, and isn't kept as it. */
	let standsIn = false;
	try {
		if (chosen) {
			const b = await chosen.read().catch(() => null);
			if (b) made = await thumbnail(b, true, chosen.cut);
			standsIn = !made;
		}
		if (!made && row.cover_file && !row.path.startsWith(SAMPLE_PREFIX)) {
			const b = await readFile(join(row.path, row.file, row.cover_file)).catch(() => null);
			if (b) made = await thumbnail(b);
		}
		if (!made) {
			const b = await pageBytes(entryId, 0);
			if (b) made = await thumbnail(b, true);
		}
	} catch {
		return null;
	}
	if (!made) return null;
	if (standsIn) return { body: made, version: '' };
	await mkdir(dir, { recursive: true });
	// One file per book: what it was made from before is gone.
	for (const f of await readdir(dir).catch(() => [] as string[]))
		if (f.startsWith(`${entryId}-`) && !f.endsWith('.partial'))
			await unlink(join(dir, f)).catch(() => undefined);
	await rename(await writePartial(path, made), path);
	return { body: made, version };
}

// ---- works ---------------------------------------------------------------------

/**
 * A Work's own cover (doc/WORKS.md, "Its names and its cover"), made when a tile
 * asks and kept as a book's is. The name has the moment the Work was made: its id
 * is another Work's once it ends. Null for one with none chosen, and for one this
 * viewer may not see, whose tile wears its face's.
 */
export async function readWorkCover(
	workId: number,
	reveal: boolean
): Promise<{ body: Buffer; version: string } | null> {
	const cover = workCoverOf(workId, reveal);
	if (!cover) return null;
	const { choice, version } = cover;
	const dir = join(coverDir(), 'works');
	const path = join(dir, `${workId}-${cover.made}-${version}.webp`);
	const kept = await readFile(path).catch(() => null);
	if (kept) return { body: kept, version };
	const bytes = await readPicture(choice.picture);
	const made = bytes && (await thumbnail(bytes, true, choice.cut).catch(() => null));
	if (!made) return null;
	await mkdir(dir, { recursive: true });
	for (const f of await readdir(dir).catch(() => [] as string[]))
		if (f.startsWith(`${workId}-`) && !f.endsWith('.partial'))
			await unlink(join(dir, f)).catch(() => undefined);
	await rename(await writePartial(path, made), path);
	return { body: made, version };
}

// ---- volumes -------------------------------------------------------------------

/** A volume's cover, kept by its EPUB file: every chapter of the volume shares one. */
const volumeCoverDir = () => join(coverDir(), 'volumes');
const volumeKey = (path: string) => createHash('sha1').update(path).digest('hex').slice(0, 20);

/**
 * A volume's own cover: the picture chosen for it, else the cover its EPUB
 * carries, kept in the cover directory by its file. A volume is a file, not an
 * entry: taking it out, UNGROUP, or a re-group in another order leaves the same
 * file, so its cover is kept; a rescan that replaces the file leaves the old
 * cover for `refreshCovers`' sweep. Hidden means hidden, as for
 * the series' and a book's cover: the same `VISIBLE_SQL`, and reveal off is a
 * 404.
 */
export async function readVolumeCover(
	entryId: number,
	reveal: boolean
): Promise<{ body: Buffer; version: string } | null> {
	const row = getDb()
		.prepare(
			`SELECT e.series_id AS series, e.file, s.path FROM entries e JOIN series s ON s.id = e.series_id
			JOIN roots r ON r.id = s.root_id
			WHERE e.id = ? AND e.available = 1 AND e.file LIKE '%.epub'
			AND (? OR ${VISIBLE_SQL})`
		)
		.get(entryId, reveal ? 1 : 0) as { series: number; file: string; path: string } | undefined;
	if (!row || !row.path || row.path.startsWith(SAMPLE_PREFIX)) return null;
	const file = join(row.path, row.file);
	let st;
	try {
		st = await stat(file);
	} catch {
		return null;
	}
	const own = volumeChoice(row.series, row.file);
	const chosen = own ? ownChoice(own, 'volume') : null;
	const version = createHash('sha1')
		.update(chosen ? chosen.key : `${st.size}|${st.mtimeMs}`)
		.digest('hex')
		.slice(0, 12);
	const dir = volumeCoverDir();
	const base = volumeKey(file);
	const path = join(dir, `${base}-${version}.webp`);
	const kept = await readFile(path).catch(() => null);
	if (kept) return { body: kept, version };
	const picked = chosen ? await chosen.read().catch(() => null) : null;
	const bytes = picked ?? (await epubCover(file));
	if (!bytes) return null;
	let made: Buffer;
	try {
		made = await thumbnail(bytes, !!picked, picked ? chosen!.cut : null);
	} catch {
		return null;
	}
	// The EPUB's stands in for a picture that is gone, and isn't kept as it.
	if (chosen && !picked) return { body: made, version: '' };
	await mkdir(dir, { recursive: true });
	// One cover per file: what it was made from before is gone.
	for (const f of await readdir(dir).catch(() => [] as string[]))
		if (f.startsWith(`${base}-`) && !f.endsWith('.partial'))
			await unlink(join(dir, f)).catch(() => undefined);
	await rename(await writePartial(path, made), path);
	return { body: made, version };
}

/** A cover of an EPUB file the library no longer has: a replaced volume's, a deleted book's. */
async function sweepVolumeCovers(): Promise<void> {
	const dir = volumeCoverDir();
	const files = await readdir(dir).catch(() => [] as string[]);
	if (files.length === 0) return;
	const live = new Set(
		(
			getDb()
				.prepare(
					`SELECT e.file, s.path FROM entries e JOIN series s ON s.id = e.series_id
					WHERE e.available = 1 AND e.file LIKE '%.epub' AND s.path != ''`
				)
				.all() as { file: string; path: string }[]
		).map((r) => volumeKey(join(r.path, r.file)))
	);
	for (const f of files)
		if (![...live].some((k) => f.startsWith(`${k}-`)))
			await unlink(join(dir, f)).catch(() => undefined);
}

// ---- seasons -------------------------------------------------------------------

/**
 * A merged show's season's cover, as it was when the season joined (doc/LIBRARY.md,
 * "Grouped series"). Hidden means hidden, as for a volume's.
 */
export async function readSeasonCover(
	seriesId: number,
	season: number,
	reveal: boolean
): Promise<{ body: Buffer; version: string } | null> {
	const row = getDb()
		.prepare(
			`SELECT f.cover_file AS file FROM series_season_facts f JOIN series s ON s.id = f.series_id
			JOIN roots r ON r.id = s.root_id
			WHERE f.series_id = ? AND f.season = ? AND f.cover_file IS NOT NULL AND (? OR ${VISIBLE_SQL})`
		)
		.get(seriesId, season, reveal ? 1 : 0) as { file: string } | undefined;
	if (!row) return null;
	const body = await readFile(join(seasonCoverDir(), row.file)).catch(() => null);
	return body && { body, version: row.file };
}

/** A copy made this recently may be a merge's that has not written its row yet. */
const SEASON_COVER_GRACE_MS = 3600_000;

/** Covers no season has: an UNGROUP's, a take-out's, a deleted show's, a failed merge's. */
function sweepSeasonCovers(): void {
	const dir = seasonCoverDir();
	let files: string[];
	try {
		files = readdirSync(dir);
	} catch {
		return;
	}
	if (files.length === 0) return;
	const live = new Set(
		getDb()
			.prepare(`SELECT cover_file FROM series_season_facts WHERE cover_file IS NOT NULL`)
			.pluck()
			.all() as string[]
	);
	for (const f of files) {
		if (live.has(f)) continue;
		try {
			if (Date.now() - statSync(join(dir, f)).mtimeMs >= SEASON_COVER_GRACE_MS)
				rmSync(join(dir, f), { force: true });
		} catch {
			// Gone already, or held open: the next pass asks again.
		}
	}
}

// ---- page thumbnails ---------------------------------------------------------------

const PAGE_THUMB_WIDTH = 320;
/** Wide enough to read a page's words by, for the duplicates list's crops. */
const PAGE_LARGE_WIDTH = 900;

/**
 * A page's thumbnail, for a book's page grid (doc/COVERS.md, "Page
 * thumbnails"): 320px wide, its own shape, made on first ask and kept as
 * `$COVER_DIR/pages/<entry>/<page>-<version>.webp`, so a chapter whose file
 * changes gets new ones. Hidden means hidden, as for the page itself.
 */
export async function readPageThumb(
	entryId: number,
	page: number,
	reveal: boolean,
	large = false
): Promise<Buffer | null> {
	const m = await manifest(entryId, reveal);
	if (!m || !Number.isInteger(page) || page < 0 || page >= m.pages.length) return null;
	const version = createHash('sha1').update(m.version).digest('hex').slice(0, 10);
	const dir = join(coverDir(), 'pages', String(entryId));
	const path = join(dir, `${page}-${version}${large ? '-large' : ''}.webp`);
	try {
		return await readFile(path);
	} catch {
		// Not made yet: made below.
	}
	const body = await readPage(entryId, page, reveal);
	if (!body) return null;
	let thumb: Buffer;
	try {
		const s = await loadSharp();
		thumb = await s(await bytesOf(body.body), { failOn: 'none', animated: false })
			.rotate()
			.resize({ width: large ? PAGE_LARGE_WIDTH : PAGE_THUMB_WIDTH, withoutEnlargement: true })
			.webp({ quality: 72 })
			.toBuffer();
	} catch {
		return null;
	}
	await mkdir(dir, { recursive: true });
	await rename(await writePartial(path, thumb), path);
	return thumb;
}
