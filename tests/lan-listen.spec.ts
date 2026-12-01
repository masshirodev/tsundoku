import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import type { NetworkInterfaceInfo } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { lanReach } from '../src/lib/server/lan.ts';
import { ownAddress, startListeners, type LanControl } from '../src/lib/server/lan-listen.ts';

/**
 * The Wi-Fi listeners' "reached" (doc/WIFI.md, "A firewall on the
 * computer"): a request from another home-network client proves the
 * computer's firewall lets a phone in, and one from the computer itself
 * proves nothing, since local traffic never meets the firewall. The rule
 * (`ownAddress`) is pure and drawn over fake interface tables here; the
 * listeners are then run for real on this machine's home address, where the
 * only client a spec has is the computer itself.
 */

const v4 = (address: string, internal = false) =>
	({ address, family: 'IPv4', internal, netmask: '', mac: '', cidr: null }) as NetworkInterfaceInfo;
const v6 = (address: string) =>
	({
		address,
		family: 'IPv6',
		internal: false,
		netmask: '',
		mac: '',
		cidr: null,
		scopeid: 0
	}) as NetworkInterfaceInfo;

/** A laptop on home Wi-Fi with Docker and a VPN up. */
const table = {
	lo: [v4('127.0.0.1', true)],
	wlan0: [v4('192.168.1.23'), v6('fe80::1')],
	docker0: [v4('172.17.0.1')],
	wg0: [v4('10.8.0.2')]
};

describe('the computer’s own address (ownAddress)', () => {
	it('is any address of any adapter of this machine, its home address first among them', () => {
		expect(ownAddress('192.168.1.23', '192.168.1.23', table)).toBe(true);
		// Docker's bridge and the VPN are the computer's too: lanReach leaves
		// them out, but a request the computer sends from them is still its own.
		expect(ownAddress('172.17.0.1', '192.168.1.23', table)).toBe(true);
		expect(ownAddress('10.8.0.2', '192.168.1.23', table)).toBe(true);
	});
	it('reads IPv4-mapped addresses as the plain ones the socket reports', () => {
		expect(ownAddress('::ffff:192.168.1.23', '::ffff:192.168.1.23', table)).toBe(true);
		expect(ownAddress('::ffff:172.17.0.1', '::ffff:192.168.1.23', table)).toBe(true);
		expect(ownAddress('::ffff:192.168.1.40', '::ffff:192.168.1.23', table)).toBe(false);
	});
	it('is never a phone on the same network, however close its address', () => {
		for (const phone of [
			'192.168.1.40',
			'192.168.1.22',
			'192.168.1.230',
			'172.17.0.2',
			'10.8.0.20'
		])
			expect(ownAddress(phone, '192.168.1.23', table), phone).toBe(false);
	});
	it('is an address the socket arrived from and at alike, though no adapter lists it yet', () => {
		// An address added since the table was read: a connection to one's own
		// address takes it as its source.
		expect(ownAddress('192.168.1.99', '192.168.1.99', table)).toBe(true);
		expect(ownAddress('192.168.1.99', '::ffff:192.168.1.99', {})).toBe(true);
		expect(ownAddress('192.168.1.40', '192.168.1.99', {})).toBe(false);
	});
	it('is nothing for no address at all', () => {
		expect(ownAddress(undefined, '192.168.1.23', table)).toBe(false);
		expect(ownAddress('', '', table)).toBe(false);
	});
});

describe('the listeners, on this machine’s home address', () => {
	const root = fileURLToPath(new URL('../', import.meta.url));
	let control: LanControl | null = null;
	let home: string | null = null;
	afterEach(async () => {
		await control?.close();
		control = null;
		if (home) rmSync(home, { recursive: true, force: true });
		home = null;
	});

	/**
	 * WI-FI on, on the home address, on a port from the OS; and one request to
	 * it from here, sending `headers`. `served` is each request's listener and
	 * its `x-tsundoku-self` as the app sees them.
	 */
	async function listenAndAsk(env: NodeJS.ProcessEnv, headers: Record<string, string> = {}) {
		const reach = lanReach();
		if (reach.kind !== 'home') return null;
		mkdirSync(join(root, 'temp'), { recursive: true });
		home = mkdtempSync(join(root, 'temp', 'lan-listen-'));
		const served: string[] = [];
		// One port from the OS for both listeners, 127.0.0.1's and the home
		// address's, as serve.ts runs them on its one port.
		control = await startListeners({
			handler: (req, res) => {
				served.push(
					`${req.headers['x-tsundoku-via']} self=${req.headers['x-tsundoku-self'] ?? '-'}`
				);
				res.end('ok');
			},
			port: await freePort(),
			home,
			reach: () => ({ kind: 'home', address: reach.address, all: [reach.address] }),
			env
		});
		const on = await control.setOn(true);
		expect(on.listening).toEqual([`${reach.address}:${control.port}`]);
		expect(on.reachedAt).toBeNull();
		const status = await get(`http://${reach.address}:${control.port}/`, headers);
		const local = (h: Record<string, string>) => get(`http://127.0.0.1:${control!.port}/`, h);
		return { status, served, reached: control.status().reachedAt, local };
	}

	it('serves the computer’s own request on its home address, and does not call it a phone', async (ctx) => {
		const r = await listenAndAsk({});
		if (!r) return ctx.skip('no home address on this machine: nothing to listen on');
		expect(r.status).toBe(200);
		// It was served, by the Wi-Fi listener: the request did arrive there,
		// marked as the computer's own for the routes (the pair link's).
		expect(r.served).toEqual(['lan self=1']);
		expect(r.reached).toBeNull();
	});

	it('marks no other request as the computer’s own, whatever the client sends', async (ctx) => {
		// The seam makes this machine's request a phone's: the one way a spec has
		// to send the Wi-Fi listener a request it must not mark.
		const r = await listenAndAsk({ TSUNDOKU_LAN_SELF_REACHES: '1' }, { 'x-tsundoku-self': '1' });
		if (!r) return ctx.skip('no home address on this machine: nothing to listen on');
		expect(r.status).toBe(200);
		expect(r.served).toEqual(['lan self=-']);
		// Nor is one on 127.0.0.1 marked, sent or not: that listener is the computer's anyway.
		await r.local({ 'x-tsundoku-self': '1' });
		await r.local({});
		expect(r.served).toEqual(['lan self=-', 'local self=-', 'local self=-']);
	});

	it('calls it a phone with the e2e’s seam set, where the e2e’s phone is this machine', async (ctx) => {
		const before = Date.now();
		const r = await listenAndAsk({ TSUNDOKU_LAN_SELF_REACHES: '1' });
		if (!r) return ctx.skip('no home address on this machine: nothing to listen on');
		expect(r.served).toEqual(['lan self=-']);
		expect(r.reached).toBeGreaterThanOrEqual(before);
	});
});

async function freePort() {
	const { createServer } = await import('node:net');
	return new Promise<number>((resolve, reject) => {
		const probe = createServer();
		probe.once('error', reject);
		probe.listen(0, '127.0.0.1', () => {
			const address = probe.address();
			const port = typeof address === 'object' && address ? address.port : 0;
			probe.close(() => resolve(port));
		});
	});
}

function get(url: string, headers: Record<string, string> = {}) {
	return new Promise<number>((resolve, reject) => {
		const req = request(url, { agent: false, headers }, (res) => {
			res.resume();
			res.on('end', () => resolve(res.statusCode ?? 0));
		});
		req.once('error', reject);
		req.end();
	});
}
