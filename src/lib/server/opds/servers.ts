import { getDb } from '../db.ts';
import { kavitaKey, maskKey, parseAddress, type Address } from '../../opds/address.ts';
import { authHeaders, NO_SIGN_IN, secretsOf, type SignIn } from '../../opds/auth.ts';
import type { Found } from '../../opds/check.ts';

/**
 * Servers of the reader's own, as the library keeps them (doc/OPDS.md,
 * "What is kept"; migration 87's `opds_servers`). The address and its sign-in
 * stay in this library: the tab's own database in the web edition, the
 * install's on a computer. A password is never shown again, a key only by
 * its last four, and every one of them is in the list SAVE A REPORT keeps out
 * (src/lib/server/secrets.ts).
 *
 * **A key in an address** (Kavita's) is kept in the catalog's address, where
 * the server reads it. Everything else that holds an address of the server
 * (a series' key, a book's pages) writes the key `{key}` instead, so a series
 * added from a server is still found after the server is added again with a
 * new key, and no address but the server's own row holds a secret.
 */

export type Server = {
	id: number;
	name: string;
	catalog: string;
	version: '1.2' | '2.0';
	pages: boolean | null;
	signIn: SignIn;
	libraries: number | null;
	series: number | null;
	addedAt: number;
	answeredAt: number | null;
	failedAt: number | null;
};

type Row = {
	id: number;
	name: string;
	catalog: string;
	version: '1.2' | '2.0';
	pages: number | null;
	sign_in: 'none' | 'basic' | 'key';
	user_name: string;
	secret: string;
	libraries: number | null;
	series: number | null;
	added_at: number;
	answered_at: number | null;
	failed_at: number | null;
};

function fromRow(r: Row): Server {
	return {
		id: r.id,
		name: r.name,
		catalog: r.catalog,
		version: r.version,
		pages: r.pages === null ? null : r.pages === 1,
		signIn:
			r.sign_in === 'basic'
				? { kind: 'basic', user: r.user_name, password: r.secret }
				: r.sign_in === 'key'
					? { kind: 'key', key: r.secret }
					: NO_SIGN_IN,
		libraries: r.libraries,
		series: r.series,
		addedAt: r.added_at,
		answeredAt: r.answered_at,
		failedAt: r.failed_at
	};
}

export function listServers(db = getDb()): Server[] {
	return (db.prepare(`SELECT * FROM opds_servers ORDER BY added_at, id`).all() as Row[]).map(
		fromRow
	);
}

export function serverById(id: number, db = getDb()): Server | null {
	const r = db.prepare(`SELECT * FROM opds_servers WHERE id = ?`).get(id) as Row | undefined;
	return r ? fromRow(r) : null;
}

/** A server's id from a route's parameter, or null for anything that isn't one. */
export function serverParam(param: string, db = getDb()): Server | null {
	return /^\d{1,9}$/.test(param) ? serverById(Number(param), db) : null;
}

/** Kavita's key, when this server's catalog carries one in its address. */
export function keyOf(s: Pick<Server, 'catalog'>): string | null {
	try {
		const u = new URL(s.catalog);
		return kavitaKey(u.pathname, u.searchParams);
	} catch {
		return null;
	}
}

export const KEY_MARK = '{key}';

/** An address of this server as it is kept: a key in it written `{key}`. */
export function keptAddress(s: Pick<Server, 'catalog'>, href: string): string {
	const key = keyOf(s);
	return key ? href.split(key).join(KEY_MARK) : href;
}

/** A kept address as the server is asked for it: `{key}` written back as the key. */
export function liveAddress(s: Pick<Server, 'catalog'>, kept: string): string {
	const key = keyOf(s);
	return key ? kept.split(KEY_MARK).join(key) : kept;
}

/** The catalog's address as the screens show it: a key by its last four. */
export const shownCatalog = (s: Pick<Server, 'catalog'>) => maskKey(s.catalog, keyOf(s));

const originOf = (href: string) => {
	try {
		return new URL(href).origin;
	} catch {
		return null;
	}
};

/**
 * The server a kept address belongs to: the one on the same scheme, host and
 * port whose catalog's path shares the most of it. A series stays in the
 * library when its server is removed (doc/OPDS.md, "REMOVE"), and is read
 * again by whichever server holds it once one is added.
 */
export function serverFor(kept: string, db = getDb()): Server | null {
	const origin = originOf(kept);
	if (!origin) return null;
	let best: { s: Server; shared: number } | null = null;
	for (const s of listServers(db)) {
		if (originOf(s.catalog) !== origin) continue;
		const a = new URL(keptAddress(s, s.catalog)).pathname;
		const b = new URL(kept).pathname;
		let shared = 0;
		while (shared < a.length && shared < b.length && a[shared] === b[shared]) shared++;
		if (!best || shared > best.shared) best = { s, shared };
	}
	return best?.s ?? null;
}

export function addServer(
	found: Found,
	name: string,
	signIn: SignIn,
	now = Date.now(),
	db = getDb()
): Server {
	const id = Number(
		db
			.prepare(
				`INSERT INTO opds_servers (name, catalog, version, pages, sign_in, user_name, secret, libraries, series, added_at, answered_at)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
			)
			.run(
				name.trim() || found.name,
				found.catalog,
				found.version,
				found.pages === null ? null : found.pages ? 1 : 0,
				signIn.kind,
				signIn.kind === 'basic' ? signIn.user : '',
				signIn.kind === 'basic' ? signIn.password : signIn.kind === 'key' ? signIn.key : '',
				found.libraries,
				found.series,
				now,
				now
			).lastInsertRowid
	);
	return serverById(id, db)!;
}

/** CHANGE SIGN-IN: only after the server took the new one (the caller checks first). */
export function setSignIn(id: number, signIn: SignIn, now = Date.now(), db = getDb()): void {
	db.prepare(
		`UPDATE opds_servers SET sign_in = ?, user_name = ?, secret = ?, answered_at = ?, failed_at = NULL WHERE id = ?`
	).run(
		signIn.kind,
		signIn.kind === 'basic' ? signIn.user : '',
		signIn.kind === 'basic' ? signIn.password : signIn.kind === 'key' ? signIn.key : '',
		now,
		id
	);
}

/** CHANGE ADDRESS (Kavita's key in it, a server that moved): only after the new one answered. */
export function setCatalog(id: number, found: Found, now = Date.now(), db = getDb()): void {
	db.prepare(
		`UPDATE opds_servers SET catalog = ?, version = ?, answered_at = ?, failed_at = NULL WHERE id = ?`
	).run(found.catalog, found.version, now, id);
}

export function renameServer(id: number, name: string, db = getDb()): void {
	if (name.trim())
		db.prepare(`UPDATE opds_servers SET name = ? WHERE id = ?`).run(name.trim().slice(0, 80), id);
}

/** A server answered, or didn't: SETTINGS' ANSWERED 4 MIN AGO and ○ NOT ANSWERING. */
export function noteAnswer(id: number, answered: boolean, now = Date.now(), db = getDb()): void {
	if (answered)
		db.prepare(`UPDATE opds_servers SET answered_at = ?, failed_at = NULL WHERE id = ?`).run(
			now,
			id
		);
	else db.prepare(`UPDATE opds_servers SET failed_at = ? WHERE id = ?`).run(now, id);
}

/** What a book of it said about pages, once one was seen: PAGES ONE BY ONE or FILES ONLY. */
export function notePages(id: number, pages: boolean, db = getDb()): void {
	db.prepare(
		`UPDATE opds_servers SET pages = ? WHERE id = ? AND (pages IS NULL OR pages != ?)`
	).run(pages ? 1 : 0, id, pages ? 1 : 0);
}

export function deleteServer(id: number, db = getDb()): void {
	db.prepare(`DELETE FROM opds_servers WHERE id = ?`).run(id);
}

/** The headers a request to this server carries. */
export const headersFor = (s: Pick<Server, 'signIn'>) => authHeaders(s.signIn);

/** Every secret the servers hold, for the list SAVE A REPORT keeps out. */
export function serverSecrets(db = getDb()): string[] {
	return listServers(db).flatMap((s) => [...secretsOf(s.signIn), keyOf(s) ?? '']);
}

/** An address typed for this server's catalog, as `parseAddress` reads it (CHANGE ADDRESS). */
export const addressOf = (text: string): Address | null => {
	const a = parseAddress(text);
	return typeof a === 'string' ? null : a;
};
