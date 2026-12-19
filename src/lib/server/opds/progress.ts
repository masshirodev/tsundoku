import { getDb } from '../db.ts';
import { kavitaKey } from '../../opds/address.ts';
import { askServer, SignInRefused } from './client.ts';
import { KEY_MARK, type Server } from './servers.ts';
import { opdsBook, type OpdsBook } from './library.ts';

/**
 * Where the reader is in a server's book, sent back to that server
 * (doc/OPDS.md, "Progress sent back"), so its own apps show it too. Only the
 * servers with an API for it: Komga (`PATCH /api/v1/books/{id}/read-progress`)
 * and Kavita (`POST /api/Reader/progress`, behind a token its API key buys).
 * Calibre-Web and a plain OPDS catalog have none, and OPDS-PSE's `lastRead`
 * is read-only, so nothing is sent to them.
 *
 * The reading route calls it after the event is recorded, so incognito, which
 * records nothing, sends nothing. It never fails the reading: a server away,
 * a refused sign-in or an answer it doesn't like is said once in the log and
 * dropped, and the next event tries again on its own.
 */

/** A server's own address for the book, from what its feed said. */
export type ProgressTarget =
	| { server: 'komga'; base: string; book: string }
	| {
			server: 'kavita';
			base: string;
			series: number;
			volume: number;
			chapter: number;
			library: number;
	  };

/** Pages turned are sent at most this often per book: the last page wins. */
export const progressTimings = { pageEveryMs: 5_000 };

/**
 * Which API takes this book's progress, read off its addresses: a Komga
 * catalog is under `/opds/v1.2/` or `/opds/v2/` and names its books
 * `/books/{id}/`; a Kavita one is `/api/opds/{key}`, and its page stream
 * carries the book's ids in its query. Any other server: none.
 */
export function progressTarget(s: Pick<Server, 'catalog'>, b: OpdsBook): ProgressTarget | null {
	const catalog = new URL(s.catalog);
	const hrefs = [b.pagesHref, ...b.files.map((f) => f.href)].filter(Boolean);
	const komga = /^(.*?)\/opds\/(?:v1\.2|v2)(?:\/|$)/.exec(catalog.pathname);
	if (komga) {
		for (const h of hrefs) {
			const m = /\/books\/([^/?#]+)\//.exec(new URL(h, s.catalog).pathname);
			if (m) return { server: 'komga', base: catalog.origin + komga[1], book: m[1] };
		}
		return null;
	}
	if (kavitaKey(catalog.pathname, catalog.searchParams) === null) return null;
	const at = catalog.pathname.indexOf('/api/opds/');
	if (at < 0) return null;
	for (const h of hrefs) {
		const q = new URL(h, s.catalog).searchParams;
		const [series, volume, chapter, library] = [
			'seriesId',
			'volumeId',
			'chapterId',
			'libraryId'
		].map((k) => Number(q.get(k) ?? NaN));
		if ([series, volume, chapter, library].every((n) => Number.isInteger(n) && n >= 0))
			return {
				server: 'kavita',
				base: catalog.origin + catalog.pathname.slice(0, at),
				series,
				volume,
				chapter,
				library
			};
	}
	return null;
}

/** What is sent: a page turned (tsundoku's, from 0), or the book finished. */
export type Progress = { page: number; completed: boolean };

const told = new Set<string>();
/** Said once per server and cause, never on every page. */
function tell(s: Server, why: string) {
	const k = `${s.id} ${why}`;
	if (told.has(k)) return;
	told.add(k);
	console.warn(`[opds] progress for ${s.name} not sent: ${why}`);
}

/**
 * Kavita's tokens, by server, with the address each was bought for: CHANGE
 * ADDRESS gives a server another key, and the old one's token is another
 * reader's.
 */
const tokens = new Map<number, { catalog: string; token: string }>();

const keptToken = (s: Server): string | null => {
	const kept = tokens.get(s.id);
	return kept?.catalog === s.catalog ? kept.token : null;
};

async function buyToken(s: Server, base: string): Promise<string | null> {
	// Written with the key's mark, so only askServer ever holds the live address.
	const href = `${base}/api/Plugin/authenticate?apiKey=${KEY_MARK}&pluginName=tsundoku`;
	const res = await askServer(s, href, { method: 'POST', accept: 'application/json' });
	if (!res.ok) {
		await res.body?.cancel().catch(() => {});
		tell(s, `its sign-in answered ${res.status}`);
		return null;
	}
	// Its UserDto; ASP.NET writes it camelCase unless told otherwise.
	const user = (await res.json().catch(() => null)) as { token?: unknown; Token?: unknown } | null;
	const token = user?.token ?? user?.Token;
	if (typeof token !== 'string' || !token) {
		tell(s, 'its sign-in gave no token');
		return null;
	}
	tokens.set(s.id, { catalog: s.catalog, token });
	return token;
}

/** One send to the server, its answer read and dropped. */
async function send(s: Server, t: ProgressTarget, b: OpdsBook, p: Progress): Promise<void> {
	let res: Response;
	if (t.server === 'komga') {
		// Komga counts pages from 1.
		res = await askServer(s, `${t.base}/api/v1/books/${encodeURIComponent(t.book)}/read-progress`, {
			method: 'PATCH',
			accept: 'application/json',
			json: p.completed ? { completed: true } : { page: p.page + 1, completed: false }
		});
	} else {
		const post = (token: string) =>
			askServer(s, `${t.base}/api/Reader/progress`, {
				method: 'POST',
				accept: 'application/json',
				headers: { Authorization: `Bearer ${token}` },
				json: {
					libraryId: t.library,
					seriesId: t.series,
					volumeId: t.volume,
					chapterId: t.chapter,
					// Kavita keeps how many pages are read, and a chapter is read at its count.
					pageNum: p.completed ? Math.max(b.pageCount ?? 0, p.page + 1) : p.page
				}
			});
		const kept = keptToken(s);
		const token = kept ?? (await buyToken(s, t.base));
		if (!token) return;
		try {
			res = await post(token);
		} catch (e) {
			if (!(e instanceof SignInRefused)) throw e;
			tokens.delete(s.id);
			// A kept token runs out on its own: one new one, and one more try.
			const fresh = kept ? await buyToken(s, t.base) : null;
			if (!fresh) throw e;
			res = await post(fresh);
		}
	}
	await res.body?.cancel().catch(() => {});
	if (!res.ok) tell(s, `it answered ${res.status}`);
}

/** The page waiting to go, per book, and its timer. */
const waiting = new Map<number, { page: number; timer: ReturnType<typeof setTimeout> }>();
/** The last send of each book under way: the next goes after it, so a page never lands on a finish. */
const sending = new Map<number, Promise<void>>();

/** What is said of an error: its name only, since a message may quote an address with a key in it. */
const named = (e: unknown) => (e instanceof Error ? e.name : 'it could not be reached');

/** Sends nothing, and never throws, for an entry of no server that takes progress. */
async function deliver(entryId: number, p: Progress): Promise<void> {
	const b = opdsBook(entryId);
	const t = b?.server && progressTarget(b.server, b);
	if (!b?.server || !t) return;
	try {
		await send(b.server, t, b, p);
	} catch (e) {
		tell(b.server, named(e));
	}
}

function go(entryId: number, p: Progress): void {
	const sent = (sending.get(entryId) ?? Promise.resolve())
		.then(() => deliver(entryId, p))
		.catch((e) => console.warn(`[opds] progress not sent: ${named(e)}`))
		.finally(() => {
			if (sending.get(entryId) === sent) sending.delete(entryId);
		});
	sending.set(entryId, sent);
}

/** The page held for a book, let go of: its timer stopped. */
function take(entryId: number): number | undefined {
	const w = waiting.get(entryId);
	if (w) clearTimeout(w.timer);
	waiting.delete(entryId);
	return w?.page;
}

function flush(entryId: number): void {
	const page = take(entryId);
	if (page !== undefined) go(entryId, { page, completed: false });
}

/**
 * Whether a page turned moves the server's place. Not in a book finished
 * here, which stays finished while it is paged through again, as tsundoku's
 * own mark does (a page would un-read it on the server), until it is marked
 * unread. And not a page read before something since (`at`, an event kept
 * offline and sent late): tsundoku's own place didn't go back for it.
 */
function moves(entryId: number, at: number): boolean {
	const e = getDb()
		.prepare(
			`SELECT own.read_at, own.last_opened_at FROM entries e
			JOIN entries own ON own.id = COALESCE(e.edition_of, e.id) WHERE e.id = ?`
		)
		.get(entryId) as { read_at: number | null; last_opened_at: number | null } | undefined;
	return !!e && e.read_at === null && (e.last_opened_at ?? 0) <= at;
}

/**
 * A reading event, after it was recorded. `page` events are held for a few
 * seconds and only the last goes; `close` sends what was held; `finish` sends
 * the book as completed, in place of anything held. Never throws: the event
 * is already saved, and the answer says so.
 */
export function sendProgress(e: {
	entryId: number;
	kind: 'open' | 'page' | 'finish' | 'close';
	page?: number;
	/** When it happened. */
	at: number;
}): void {
	try {
		// Most books are no server's: they are let go here, before any timer.
		const b = opdsBook(e.entryId);
		if (!b?.server || !progressTarget(b.server, b)) return;
		if (e.kind === 'finish') {
			const held = take(e.entryId);
			go(e.entryId, { page: e.page ?? held ?? 0, completed: true });
		} else if (e.kind === 'close') flush(e.entryId);
		else if (e.kind === 'page' && e.page !== undefined && moves(e.entryId, e.at)) {
			const w = waiting.get(e.entryId);
			if (w) w.page = e.page;
			else
				waiting.set(e.entryId, {
					page: e.page,
					timer: setTimeout(() => flush(e.entryId), progressTimings.pageEveryMs)
				});
		}
	} catch (err) {
		console.warn(`[opds] progress not sent: ${named(err)}`);
	}
}

/** For the specs: every send under way, and the held pages sent now. */
export async function progressSettled(): Promise<void> {
	for (const id of [...waiting.keys()]) flush(id);
	await Promise.all([...sending.values()]);
}

/** For the specs: nothing held, no token, nothing said yet. */
export function forgetProgress(): void {
	for (const w of waiting.values()) clearTimeout(w.timer);
	waiting.clear();
	tokens.clear();
	told.clear();
}
