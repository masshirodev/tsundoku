import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';

/**
 * What SIGN OUT on SETTINGS › 08 — DEVICES ends, and what it doesn't
 * (doc/WIFI.md, "Signing in over Wi-Fi" and "Limits"; doc/SIGN-IN.md).
 *
 * The case it answers: a paired phone's cookie copied off the phone (by an
 * extension reading the app's own files, doc/ANDROID-EDITION.md, "Trust") and
 * sent from somewhere else. The copy is the same token, so it must be refused
 * by the very next read once the phone is signed out, at both of the hook's
 * doors: the token install's (`pairedBy`, behind `tailnetDoor`) and a friend's
 * Wi-Fi listener (`friendPaired`). Each case shows the copy accepted first, so
 * a refusal afterwards means the sign-out did it.
 *
 * Two sign-ins are not ended by it, and are held here as they are: a pairing
 * whose phone never checked in has no DEVICES row to sign out (it is pruned
 * instead, once no request has carried it for `UNSYNCED_KEEP_MS`), and a
 * session made with the password (or the token) is not a pairing at all.
 */

process.env.DATABASE_PATH = ':memory:';
vi.mock('$env/dynamic/private', () => ({ env: process.env }));
vi.mock('$app/environment', () => ({ dev: false, browser: false, building: false }));

const {
	PAIRED_COOKIE,
	addPaired,
	friendPaired,
	linkPaired,
	pairedBy,
	pairedCookie,
	pairedCount,
	pairedDevices,
	pruneUnsynced,
	readPaired,
	signOutDevice,
	UNSYNCED_KEEP_MS
} = await import('$lib/server/pairing');
const { getDb } = await import('$lib/server/db');
const { friendAuthed, isValidSession, sessionValueFor } = await import('$lib/server/auth');
const { makeLogin, readLogin, sessionFor, writeLogin } = await import('$lib/server/login');

type Check = Parameters<typeof readPaired>[2];

/** SvelteKit's `cookies`, as far as `readPaired` uses it: one browser's jar for one host. */
function jar(cookies: Record<string, string>) {
	const kept = new Map(Object.entries(cookies));
	return {
		kept,
		get: (name: string) => kept.get(name),
		set: (name: string, value: string) => void kept.set(name, value),
		delete: (name: string) => void kept.delete(name)
	};
}

/** The hook's two doors for a paired cookie (src/hooks.server.ts). */
const DOORS: [string, Check][] = [
	['the token install’s tailnet door', (t) => pairedBy(t)],
	['a friend’s Wi-Fi listener', (t) => friendPaired(true, t)]
];

const URLS = [new URL('http://192.168.77.23:42143/'), new URL('https://zen.tailnet.ts.net/')];

const LABEL = 'Phone signed out';
afterAll(() => {
	getDb().prepare(`DELETE FROM paired_devices WHERE label LIKE ?`).run(`${LABEL}%`);
});

describe('SIGN OUT and a paired cookie', () => {
	it('a copied paired cookie signs nothing in once its phone is signed out', () => {
		const url = URLS[0];
		const token = addPaired({ label: LABEL, address: '192.168.77.40' });
		linkPaired(token, 'dev-sign-out-copied');
		const phone = jar({ [pairedCookie(url)]: token });
		const copy = jar({ [pairedCookie(url)]: token });

		for (const [door, check] of DOORS)
			for (const [who, j] of [
				['the phone', phone],
				['the copy', copy]
			] as const)
				expect(readPaired(j, url, check)?.deviceId, `${who} at ${door}, before`).toBe(
					'dev-sign-out-copied'
				);

		expect(signOutDevice('dev-sign-out-copied')).toBe(true);

		// The very next read: no time passes, and nothing else is called in between.
		for (const [door, check] of DOORS)
			for (const [who, j] of [
				['the phone', phone],
				['the copy', copy]
			] as const)
				expect(readPaired(j, url, check), `${who} at ${door}, after`).toBeNull();
		expect(pairedBy(token)).toBeNull();
		expect(pairedDevices().has('dev-sign-out-copied')).toBe(false);
	});

	it('a phone paired at two origins is signed out at both, copies included', () => {
		const tokens = URLS.map((url, i) => {
			const t = addPaired({ label: `${LABEL} ${i}`, address: url.hostname });
			linkPaired(t, 'dev-sign-out-two');
			return t;
		});
		const copies = URLS.map((url, i) => jar({ [pairedCookie(url)]: tokens[i] }));
		URLS.forEach((url, i) => {
			for (const [door, check] of DOORS)
				expect(readPaired(copies[i], url, check), `${url.origin} at ${door}, before`).not.toBe(
					null
				);
		});

		expect(signOutDevice('dev-sign-out-two')).toBe(true);

		URLS.forEach((url, i) => {
			for (const [door, check] of DOORS)
				expect(readPaired(copies[i], url, check), `${url.origin} at ${door}, after`).toBeNull();
		});
	});

	it('a copy carried under the older shared name signs nothing in once its phone is signed out', () => {
		const url = URLS[0];
		const token = addPaired({ label: `${LABEL} shared`, address: '192.168.77.41' });
		linkPaired(token, 'dev-sign-out-shared');
		// One copy read before (which moves it to this origin's name), one never read.
		const moved = jar({ [PAIRED_COOKIE]: token });
		expect(readPaired(moved, url, (t) => pairedBy(t))?.deviceId).toBe('dev-sign-out-shared');
		expect(moved.kept.get(pairedCookie(url))).toBe(token);
		const untouched = () => jar({ [PAIRED_COOKIE]: token });
		for (const [door, check] of DOORS)
			expect(readPaired(untouched(), url, check), `${door}, before`).not.toBeNull();

		expect(signOutDevice('dev-sign-out-shared')).toBe(true);

		for (const [door, check] of DOORS) {
			expect(readPaired(moved, url, check), `the moved copy at ${door}`).toBeNull();
			const j = untouched();
			expect(readPaired(j, url, check), `the shared-name copy at ${door}`).toBeNull();
			// Refused, so it is not written again under this origin's name either.
			expect(j.kept.has(pairedCookie(url))).toBe(false);
		}
	});

	it('signing one phone out leaves another phone’s pairing signed in', () => {
		const url = URLS[0];
		const mine = addPaired({ label: `${LABEL} mine`, address: '192.168.77.42' });
		const other = addPaired({ label: `${LABEL} other`, address: '192.168.77.43' });
		linkPaired(mine, 'dev-sign-out-mine');
		linkPaired(other, 'dev-sign-out-other');
		expect(signOutDevice('dev-sign-out-mine')).toBe(true);
		expect(readPaired(jar({ [pairedCookie(url)]: mine }), url, (t) => pairedBy(t))).toBeNull();
		expect(readPaired(jar({ [pairedCookie(url)]: other }), url, (t) => pairedBy(t))?.deviceId).toBe(
			'dev-sign-out-other'
		);
		signOutDevice('dev-sign-out-other');
	});
});

describe('what SIGN OUT cannot reach', () => {
	it('a pairing whose phone never checked in has no DEVICES row, so no SIGN OUT ends it', () => {
		const url = URLS[0];
		const label = `${LABEL} never checked in`;
		const token = addPaired({ label, address: '192.168.77.44' });
		const copy = jar({ [pairedCookie(url)]: token });
		expect(readPaired(copy, url, (t) => pairedBy(t))?.deviceId).toBeNull();
		// No row in DEVICES to press SIGN OUT on.
		expect([...pairedDevices().values()].some((p) => p.label === label)).toBe(false);
		// SIGN OUT on every other device, and on an id nobody has, removes nothing of it.
		for (const id of [...pairedDevices().keys(), 'dev-sign-out-nobody', '']) signOutDevice(id);
		for (const [door, check] of DOORS)
			expect(readPaired(copy, url, check)?.label, `${door}, after`).toBe(label);
		// Once that phone checks in it has a row, and SIGN OUT ends the copy too.
		linkPaired(token, 'dev-sign-out-late');
		expect(signOutDevice('dev-sign-out-late')).toBe(true);
		expect(readPaired(copy, url, (t) => pairedBy(t))).toBeNull();
	});

	it('a pairing never checked in and unseen for a month is pruned, its copy refused with it', () => {
		const url = URLS[0];
		const now = Date.now();
		const old = now - UNSYNCED_KEEP_MS - 1;
		const gone = addPaired({ label: `${LABEL} unseen, unsynced`, address: '192.168.77.45' }, old);
		const fresh = addPaired(
			{ label: `${LABEL} seen, unsynced`, address: '192.168.77.46' },
			now - UNSYNCED_KEEP_MS + 60_000
		);
		const synced = addPaired({ label: `${LABEL} unseen, synced`, address: '192.168.77.47' }, old);
		linkPaired(synced, 'dev-sign-out-unseen');
		const count = pairedCount(old);
		// Counting is where it is pruned: the old unsynced one alone goes.
		expect(pairedCount(now)).toBe(count - 1);
		expect(pairedBy(gone)).toBeNull();
		for (const [door, check] of DOORS)
			expect(readPaired(jar({ [pairedCookie(url)]: gone }), url, check), door).toBeNull();
		expect(pairedBy(fresh)?.deviceId).toBeNull();
		expect(pairedBy(synced)?.deviceId).toBe('dev-sign-out-unseen');
		// Nothing left to drop: a second prune looks and writes nothing.
		expect(pruneUnsynced(now)).toBe(0);
		signOutDevice('dev-sign-out-unseen');
	});

	it('GET STARTED prunes as NO PHONE HAS REACHED does, so the two counts agree', async () => {
		const { startFacts } = await import('$lib/server/start');
		const old = Date.now() - UNSYNCED_KEEP_MS - 1;
		const gone = addPaired({ label: `${LABEL} unseen, started`, address: '192.168.77.49' }, old);
		const rows = () =>
			(getDb().prepare(`SELECT COUNT(*) AS n FROM paired_devices`).get() as { n: number }).n;
		const before = rows();
		// GET STARTED reads first here: its own read drops the row.
		const phones = startFacts(true).phones;
		expect(rows()).toBe(before - 1);
		expect(pairedBy(gone)).toBeNull();
		const devices = (
			getDb()
				.prepare(`SELECT COUNT(*) AS n FROM devices WHERE kind IN ('phone', 'tablet', 'tv')`)
				.get() as { n: number }
		).n;
		expect(phones).toBe(pairedCount() + devices);
	});

	it('a never checked-in phone that keeps using its cookie is seen, and never pruned', () => {
		const start = Date.now() - 2 * UNSYNCED_KEEP_MS;
		const token = addPaired({ label: `${LABEL} used, unsynced`, address: '192.168.77.48' }, start);
		// A request a fortnight in, then one a month after that: each is seen.
		const half = UNSYNCED_KEEP_MS / 2;
		expect(pairedBy(token, start + half)).not.toBeNull();
		expect(pruneUnsynced(start + half + UNSYNCED_KEEP_MS - 1)).toBe(0);
		expect(pairedBy(token, start + half + UNSYNCED_KEEP_MS - 1)).not.toBeNull();
		expect(pruneUnsynced(start + 2 * UNSYNCED_KEEP_MS)).toBe(0);
		expect(pairedBy(token)).not.toBeNull();
		getDb().prepare(`DELETE FROM paired_devices WHERE label = ?`).run(`${LABEL} used, unsynced`);
	});

	describe('a session made with the password or the token', () => {
		const home = mkdtempSync(join(tmpdir(), 'tsundoku-sign-out-'));
		const token = process.env.TSUNDOKU_TOKEN;
		afterEach(() => {
			if (token === undefined) delete process.env.TSUNDOKU_TOKEN;
			else process.env.TSUNDOKU_TOKEN = token;
		});
		afterAll(() => rmSync(home, { recursive: true, force: true }));

		it('a password’s session outlives a device’s SIGN OUT, and ends when the password changes', () => {
			writeLogin(home, makeLogin('the first password'));
			const cookie = sessionFor(readLogin(home)!);
			// The same phone is paired too, and checked in: SIGN OUT has its row.
			const paired = addPaired({ label: `${LABEL} with a password`, address: '192.168.77.45' });
			linkPaired(paired, 'dev-sign-out-password');
			expect(friendAuthed(readLogin(home), cookie, true)).toBe(true);

			expect(signOutDevice('dev-sign-out-password')).toBe(true);
			expect(pairedBy(paired)).toBeNull();
			// The session is derived from the login's secret, not stored: nothing to delete.
			expect(friendAuthed(readLogin(home), cookie, true)).toBe(true);

			// CHANGE in SETTINGS writes a new login, with a new secret.
			writeLogin(home, makeLogin('the second password'));
			expect(friendAuthed(readLogin(home), cookie, true)).toBe(false);
			expect(friendAuthed(readLogin(home), sessionFor(readLogin(home)!), true)).toBe(true);
		});

		it('a token’s session outlives a device’s SIGN OUT, and ends when the token changes', () => {
			process.env.TSUNDOKU_TOKEN = 'the first token, long enough';
			const cookie = sessionValueFor('the first token, long enough');
			const paired = addPaired({ label: `${LABEL} with the token`, address: '100.64.0.9' });
			linkPaired(paired, 'dev-sign-out-token');
			expect(isValidSession(cookie)).toBe(true);

			expect(signOutDevice('dev-sign-out-token')).toBe(true);
			expect(isValidSession(cookie)).toBe(true);

			process.env.TSUNDOKU_TOKEN = 'the second token, long enough';
			expect(isValidSession(cookie)).toBe(false);
		});
	});
});
