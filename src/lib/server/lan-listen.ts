import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { join } from './fspath.ts';
import { isPrivateV4, lanReach, type LanReach } from './lan.ts';

/**
 * The listeners of a friend's install (doc/WIFI.md), run by
 * scripts/serve.ts in local mode in place of adapter-node's own: one on
 * 127.0.0.1, always, and one on each home-network address while WI-FI is on.
 * SETTINGS switches them through `globalThis.__tsundokuLan` (src/lib/server/
 * wifi.ts), in the same process, so ON never restarts the app.
 *
 * Every request is told which listener it came in by (`x-tsundoku-via`, which
 * the hook reads: local or lan) and that it's plain http
 * (`x-tsundoku-proto`, adapter-node's PROTOCOL_HEADER), both overwritten
 * whatever a client sent; a request a Wi-Fi listener takes from the
 * computer itself is also marked `x-tsundoku-self: 1` (`ownAddress`), and
 * every other request has that header removed, so no client can claim it.
 * The origin is then the Host it asked for, so a
 * form posted from the phone's address passes the origin check there and
 * one from localhost passes it here. The hook refuses a Host that isn't one
 * of these addresses (DNS rebinding), and this refuses a client that isn't
 * on a private network at all.
 *
 * Plain node: serve.ts imports it before the app exists.
 */

type Handler = (req: IncomingMessage, res: ServerResponse, next: () => void) => void;

export type LanStatus = {
	on: boolean;
	reach: LanReach;
	/** Where it listens now, ip:port. */
	listening: string[];
	/** The address the router took away, and the new one, for the band that says so. */
	changed: { from: string; to: string } | null;
	error: string | null;
	/** Windows asks, once, the first time: STARTING… names the dialog until then. */
	firstTime: boolean;
	/**
	 * When a request last came in by a Wi-Fi listener from another
	 * home-network client, any request at all: proof the computer's firewall
	 * lets a phone in, whatever the request then gets. Never the computer's
	 * own requests (`ownAddress`: the home address typed in a second tab),
	 * which never meet the firewall; a second computer in the house does count, since
	 * its request crosses the firewall as a phone's does. Null until one does by
	 * the listeners open now: closing them (OFF, a moved address) forgets it,
	 * since new listeners can meet a new rule. Optional for the fakes that
	 * stand in for this object.
	 */
	reachedAt?: number | null;
};

export type LanControl = {
	status(): LanStatus;
	setOn(on: boolean): Promise<LanStatus>;
	/** Every listener closed, for shutting down (serve.ts). */
	close(): Promise<void>;
	port: number;
};

type Saved = { on: boolean; started: boolean; address: string | null };

const plainV4 = (a: string | undefined) => (a ?? '').replace(/^::ffff:/, '');

/**
 * Whether a request came from this computer itself: its source is one of the
 * computer's own IPv4 addresses, on any adapter (Docker's bridge and a VPN
 * included, which `lanReach` leaves out: a request the computer sends from
 * them is still its own), or the address it arrived at (a connection to
 * one's own address takes that address as its source, even one added since
 * the table was read). Local traffic never meets the firewall, so it proves
 * nothing about whether a phone can come in: the home address typed in a
 * second tab on the computer is the case. The QR's link opened there is not
 * covered by this alone: it redeems the code and pairs that tab, and a
 * pairing keeps NO PHONE HAS REACHED away (doc/WIFI.md, "Limits"); the pair
 * route can refuse it by `x-tsundoku-self`.
 */
export function ownAddress(
	remote: string | undefined,
	local: string | undefined,
	interfaces: ReturnType<typeof networkInterfaces> = networkInterfaces()
): boolean {
	const from = plainV4(remote);
	if (!from) return false;
	if (from === plainV4(local)) return true;
	return Object.values(interfaces).some((list) =>
		(list ?? []).some((a) => a.family === 'IPv4' && a.address === from)
	);
}

export function startListeners(o: {
	handler: Handler;
	port: number;
	home: string;
	/** How often a change of address is looked for while on. */
	every?: number;
	reach?: () => LanReach;
	/** Where the e2e's seam is read (process.env); a spec's own. */
	env?: NodeJS.ProcessEnv;
}): Promise<LanControl> {
	const reachNow = o.reach ?? (() => lanReach());
	// The e2e's seam, read only when set and set by no launcher
	// (ops/release/launcher/plan.ts): the e2e's "phone" is this machine on its
	// own home address, so its requests must count as a phone's there.
	const selfReaches = (o.env ?? process.env).TSUNDOKU_LAN_SELF_REACHES === '1';
	// This machine's adapters, read again on every `follow()` (15 s while on)
	// rather than per request (about 0.3 ms a call here, on every asset of every
	// page); an address added since is still caught by remote === local.
	let interfaces = networkInterfaces();
	const file = join(o.home, 'wifi.json');
	const read = (): Saved => {
		try {
			const s = JSON.parse(readFileSync(file, 'utf8')) as Partial<Saved>;
			return { on: s.on === true, started: s.started === true, address: s.address ?? null };
		} catch {
			return { on: false, started: false, address: null };
		}
	};
	const saved = read();
	const save = () => {
		try {
			writeFileSync(file, JSON.stringify(saved) + '\n');
		} catch {
			// A data folder that can't be written: on until the next start.
		}
	};

	const serve =
		(via: 'local' | 'lan') =>
		(req: IncomingMessage, res: ServerResponse, self = false) => {
			req.headers['x-tsundoku-via'] = via;
			req.headers['x-tsundoku-proto'] = 'http';
			// Overwritten on every request, as the two above: a client's own is never kept.
			if (self) req.headers['x-tsundoku-self'] = '1';
			else delete req.headers['x-tsundoku-self'];
			o.handler(req, res, () => {
				res.statusCode = 404;
				res.end('not found');
			});
		};

	const lan = new Map<string, Server>();
	let reach: LanReach = { kind: 'none' };
	let changed: LanStatus['changed'] = null;
	let error: string | null = null;
	let timer: ReturnType<typeof setInterval> | null = null;
	let reachedAt: number | null = null;

	const listenOn = (address: string) =>
		new Promise<void>((ok, no) => {
			const lanServe = serve('lan');
			const s = createServer((req, res) => {
				// Only a home network's clients: never the internet, whatever a router forwards.
				if (!isPrivateV4(plainV4(req.socket.remoteAddress))) {
					res.statusCode = 403;
					return res.end('not on this network');
				}
				// A phone's request, never the computer's own (the home address typed in
				// a second tab): only one from another machine crossed the firewall. The
				// e2e's seam counts its own as a phone's, and marks none as its own.
				const self =
					!selfReaches && ownAddress(req.socket.remoteAddress, req.socket.localAddress, interfaces);
				if (!self) reachedAt = Date.now();
				lanServe(req, res, self);
			});
			s.once('error', no);
			s.listen(o.port, address, () => {
				s.off('error', no);
				lan.set(address, s);
				ok();
			});
		});

	const closeAll = async () => {
		await Promise.all(
			[...lan.values()].map(
				(s) =>
					new Promise<void>((ok) => {
						s.close(() => ok());
						s.closeAllConnections();
					})
			)
		);
		lan.clear();
		reachedAt = null;
	};

	/** Listen where the home network is now; note a moved address. */
	const follow = async () => {
		interfaces = networkInterfaces();
		reach = reachNow();
		const want = reach.kind === 'home' ? reach.all : [];
		const same = want.length === lan.size && want.every((a) => lan.has(a));
		if (!same) {
			await closeAll();
			error = null;
			for (const a of want)
				try {
					await listenOn(a);
				} catch (e) {
					error = e instanceof Error ? e.message : String(e);
				}
		}
		if (reach.kind === 'home') {
			if (saved.address && saved.address !== reach.address)
				changed = { from: saved.address, to: reach.address };
			if (saved.address !== reach.address) {
				saved.address = reach.address;
				save();
			}
		}
	};

	const status = (): LanStatus => ({
		on: saved.on,
		reach: saved.on ? reach : reachNow(),
		listening: [...lan.keys()].map((a) => `${a}:${o.port}`),
		changed,
		error,
		firstTime: !saved.started,
		reachedAt
	});

	const setOn = async (on: boolean): Promise<LanStatus> => {
		if (on) {
			const r = reachNow();
			// Only a public address, and ON can't be pressed.
			if (r.kind === 'public') {
				reach = r;
				return status();
			}
			saved.on = true;
			save();
			await follow();
			if (lan.size) {
				saved.started = true;
				save();
			}
			timer ??= setInterval(() => void follow(), o.every ?? 15_000);
			timer.unref?.();
		} else {
			saved.on = false;
			save();
			if (timer) clearInterval(timer);
			timer = null;
			await closeAll();
		}
		return status();
	};

	return new Promise((ok, no) => {
		const local = createServer(serve('local'));
		local.once('error', no);
		local.listen(o.port, '127.0.0.1', async () => {
			local.off('error', no);
			const close = async () => {
				if (timer) clearInterval(timer);
				timer = null;
				await closeAll();
				await new Promise<void>((done) => {
					local.close(() => done());
					local.closeAllConnections();
				});
			};
			const control: LanControl = { status, setOn, close, port: o.port };
			if (saved.on) await setOn(true);
			ok(control);
		});
	});
}

/** Whether this data folder has WI-FI switched on, for a line at start. */
export const wifiSaved = (home: string) =>
	existsSync(join(home, 'wifi.json')) &&
	readFileSync(join(home, 'wifi.json'), 'utf8').includes('"on":true');
