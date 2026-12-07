import { randomUUID } from 'node:crypto';
import { isOwnNetwork } from '../../fetcher/reach.ts';
import { hostPort, kavitaKey, maskKey, parseAddress, type Address } from '../../opds/address.ts';
import { checkServer, type CheckResult, type Found } from '../../opds/check.ts';
import { NO_SIGN_IN, signInFrom, signInLine, type SignIn } from '../../opds/auth.ts';
import { addServer, setCatalog, setSignIn, serverById, type Server } from './servers.ts';
import { forgetServer } from './client.ts';

/**
 * ADD A SERVER, the server's half (doc/OPDS.md, "Adding a server"; the
 * handoff's note n2). The page asks the fetcher to ALLOW first, where it
 * must; this side reaches the server (https, then http), reads its catalog,
 * and keeps a FOUND for ADD THE SERVER to take, by a ticket rather than the
 * password again: a found check is held here ten minutes, and nothing is kept
 * in the library until ADD.
 */

/** Where an address is, for step 01: on the reader's own network (the fetcher asks), or out on the internet. */
export type Where = { host: string; ownNetwork: boolean; key: boolean };

/** What the address field says as it is typed, or why it is no address. */
export function whereIs(text: string): Where | { refused: string } {
	const a = parseAddress(text);
	if (typeof a === 'string') return { refused: a };
	return { host: hostPort(a), ownNetwork: ownNetwork(a), key: a.key !== null };
}

function ownNetwork(a: Address): boolean {
	try {
		return isOwnNetwork(new URL(`http://${a.host.includes(':') ? `[${a.host}]` : a.host}/`));
	} catch {
		return false;
	}
}

/** What CHECK shows: the result, with the address's facts and a ticket when FOUND. */
export type Checked = {
	address: string;
	where: Where;
	result: ShownResult;
	ticket: string | null;
	signIn: { kind: SignIn['kind']; who: string };
};

/** A result as the page may see it: a catalog with a key in it shows only the key's last four. */
export type ShownResult =
	(Omit<Found, 'catalog'> & { catalog: string }) | Exclude<CheckResult, Found>;

const HOLD_MS = 10 * 60_000;
const held = new Map<string, { at: number; found: Found; signIn: SignIn; text: string }>();

function hold(found: Found, signIn: SignIn, text: string): string {
	const now = Date.now();
	for (const [k, v] of held) if (now - v.at > HOLD_MS) held.delete(k);
	const ticket = randomUUID();
	held.set(ticket, { at: now, found, signIn, text });
	return ticket;
}

const keyIn = (catalog: string) => {
	try {
		const u = new URL(catalog);
		return kavitaKey(u.pathname, u.searchParams);
	} catch {
		return null;
	}
};

const masked = (catalog: string) => maskKey(catalog, keyIn(catalog));

/**
 * A result as the page may see it: the key is in every address the server
 * gave (its tabs, its search), not only the catalog's, so all of it is masked.
 */
function shownOf(r: CheckResult): ShownResult {
	if (r.kind !== 'found' && r.kind !== 'sign-in') return r;
	const key = keyIn(r.catalog);
	return key ? (JSON.parse(maskKey(JSON.stringify(r), key)) as ShownResult) : r;
}

const fetchOf = (url: string, init: { headers: Record<string, string> }) => fetch(url, init);

export type CheckAsked = { address: string; way: string; user: string; secret: string };

/** CHECK, and SIGN IN AND CHECK: a refusal of the address itself is the field's error. */
export async function check(asked: CheckAsked): Promise<Checked | { refused: string }> {
	const a = parseAddress(asked.address);
	if (typeof a === 'string') return { refused: a };
	let signIn: SignIn = NO_SIGN_IN;
	if (asked.way === 'basic' || asked.way === 'key') {
		const s = signInFrom(asked.way, asked.user, asked.secret);
		if (typeof s === 'string') return { refused: s };
		signIn = s;
	}
	const result = await checkServer(a, fetchOf, signIn);
	const where = { host: hostPort(a), ownNetwork: ownNetwork(a), key: a.key !== null };
	const shown = shownOf(result);
	return {
		address: a.key ? masked(asked.address.trim()) : asked.address.trim(),
		where,
		result: shown,
		ticket: result.kind === 'found' ? hold(result, signIn, asked.address) : null,
		signIn: signInLine(signIn)
	};
}

/** ADD THE SERVER: what CHECK found, under the name given. Null once the ticket is gone (CHECK again). */
export function addHeld(ticket: string, name: string): Server | null {
	const h = held.get(ticket);
	if (!h || Date.now() - h.at > HOLD_MS) return null;
	held.delete(ticket);
	return addServer(h.found, name, h.signIn);
}

/**
 * CHANGE SIGN-IN and CHANGE ADDRESS: checked with the server first, and
 * nothing kept that it refuses. Returns the check's result for the row.
 */
export async function recheck(
	id: number,
	asked: Partial<CheckAsked>
): Promise<
	{ ok: true } | { ok: false; result: ShownResult | { kind: 'refused-address'; why: string } }
> {
	const s = serverById(id);
	if (!s) return { ok: false, result: { kind: 'no-answer', message: 'no such server' } };
	const text = asked.address ?? s.catalog;
	const a = parseAddress(text);
	if (typeof a === 'string') return { ok: false, result: { kind: 'refused-address', why: a } };
	let signIn: SignIn = s.signIn;
	if (asked.way !== undefined) {
		if (asked.way === 'none') signIn = NO_SIGN_IN;
		else {
			const made = signInFrom(asked.way, asked.user ?? '', asked.secret ?? '');
			if (typeof made === 'string')
				return { ok: false, result: { kind: 'refused-address', why: made } };
			signIn = made;
		}
	}
	const r = await checkServer(a, fetchOf, signIn);
	if (r.kind !== 'found') {
		return { ok: false, result: shownOf(r) };
	}
	if (asked.address !== undefined) setCatalog(id, r);
	if (asked.way !== undefined) setSignIn(id, signIn);
	forgetServer(id);
	return { ok: true };
}

/** For tests. */
export const forgetHeld = () => held.clear();
