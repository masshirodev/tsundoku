import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NetworkInterfaceInfo } from 'node:os';
import {
	PROBE_KEEP_MS,
	QUIET_MS,
	firewallCommands,
	firewallFound,
	firewallKept,
	forgetProbe,
	noPhoneYet,
	platformOf,
	probeFirewall,
	quietMs,
	readFirewalld,
	readUfw,
	runCommand,
	serverPlatform,
	type Ran
} from '../src/lib/server/firewall';
import { homeSubnet, networkOf, privateBlock } from '../src/lib/server/lan';

/**
 * A firewall on the computer (doc/WIFI.md, "A firewall on the
 * computer"): what the unprivileged probe reads from each answer, that a
 * missing command, a refusal and a timeout are all "unknown", the lines to
 * copy with the port and the computer's own network, and when the panel
 * asks whether a firewall is in the way.
 */

const ran = (out: string, code = 0): Ran => ({ code, out });

/** A probe that finds ufw on after `ms`, and logs each command it was asked. */
const heldProbe = (ms: number) => {
	const asked: string[] = [];
	const later = <T>(v: T) => new Promise<T>((done) => setTimeout(() => done(v), ms));
	return {
		asked,
		probes: {
			run: (cmd: string, args: string[]) => {
				asked.push([cmd, ...args].join(' '));
				return later<Ran>(cmd === 'systemctl' ? ran('active\n') : null);
			},
			read: () => later<string | null>('ENABLED=yes\n')
		}
	};
};

describe('the platform is the server’s', () => {
	it('maps every platform Node names', () => {
		expect(platformOf('linux')).toBe('linux');
		expect(platformOf('win32')).toBe('windows');
		for (const p of ['darwin', 'freebsd', 'openbsd', 'sunos', 'aix', 'android', ''])
			expect(platformOf(p)).toBe('other');
	});
	it('is process.platform unless the e2e names one', () => {
		expect(serverPlatform({})).toBe(platformOf(process.platform));
		expect(serverPlatform({ TSUNDOKU_FIREWALL_PLATFORM: 'win32' })).toBe('windows');
		expect(serverPlatform({ TSUNDOKU_FIREWALL_PLATFORM: '' })).toBe(platformOf(process.platform));
	});
});

describe('ufw, read without root', () => {
	const on = 'ENABLED=yes\nLOGLEVEL=low\n';
	it('is on only with its unit active and ENABLED=yes', () => {
		expect(readUfw(ran('active\n'), on)).toBe('on');
		expect(readUfw(ran('active\n'), '# comment\n  ENABLED = YES \n')).toBe('on');
	});
	it('is off when either says so (Arch ships ENABLED=yes with the unit not enabled)', () => {
		// Seen on Arch: ENABLED=yes in /etc/ufw/ufw.conf, `systemctl is-active ufw` inactive (exit 3).
		expect(readUfw(ran('inactive\n', 3), on)).toBe('off');
		expect(readUfw(ran('failed\n', 3), on)).toBe('off');
		// Ubuntu after `ufw disable`: the unit stays active.
		expect(readUfw(ran('active\n'), 'ENABLED=no\n')).toBe('off');
	});
	it('is unknown when nothing can be read', () => {
		expect(readUfw(null, on)).toBe('unknown');
		expect(readUfw(ran('active\n'), null)).toBe('unknown');
		expect(readUfw(ran('active\n'), 'LOGLEVEL=low\n')).toBe('unknown');
		expect(readUfw(ran('activating\n', 3), on)).toBe('unknown');
		expect(readUfw(ran(''), on)).toBe('unknown');
	});
});

describe('firewalld, read without root', () => {
	it('reads firewall-cmd --state', () => {
		expect(readFirewalld(ran('running\n'))).toBe('on');
		expect(readFirewalld(ran('not running\n', 252))).toBe('off');
		expect(readFirewalld(null)).toBe('unknown');
		expect(readFirewalld(ran('Authorization failed.\n', 1))).toBe('unknown');
	});
});

describe('running a probe command', () => {
	it('gives the exit code and output of a command that ran', async () => {
		expect(await runCommand(process.execPath, ['-e', 'process.stdout.write("running")'])).toEqual({
			code: 0,
			out: 'running'
		});
		expect(
			await runCommand(process.execPath, [
				'-e',
				'process.stdout.write("inactive"); process.exit(3)'
			])
		).toEqual({ code: 3, out: 'inactive' });
	});
	it('is null for a missing binary', async () => {
		expect(await runCommand('tsundoku-no-such-firewall-cmd', ['--state'])).toBeNull();
	});
	it('is null for one that runs past its time, and returns within it', async () => {
		const t = Date.now();
		expect(
			await runCommand(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'], 300)
		).toBeNull();
		expect(Date.now() - t).toBeLessThan(5000);
	});
});

describe('the probe', () => {
	type Answers = Record<string, Ran>;
	const runner = (a: Answers) => async (cmd: string, args: string[]) =>
		a[`${cmd} ${args.join(' ')}`] ?? null;
	const conf = (text: string | null) => async () => text;

	it('names ufw, then firewalld, and neither when both are off or unknown', async () => {
		const ufwOn = { 'systemctl is-active ufw': ran('active\n') };
		const fwdOn = { 'firewall-cmd --state': ran('running\n') };
		expect(await probeFirewall({ run: runner(ufwOn), read: conf('ENABLED=yes') })).toBe('ufw');
		expect(
			await probeFirewall({ run: runner({ ...ufwOn, ...fwdOn }), read: conf('ENABLED=yes') })
		).toBe('ufw');
		expect(await probeFirewall({ run: runner(fwdOn), read: conf(null) })).toBe('firewalld');
		expect(await probeFirewall({ run: runner({}), read: conf(null) })).toBeNull();
		expect(
			await probeFirewall({
				run: runner({
					'systemctl is-active ufw': ran('inactive\n', 3),
					'firewall-cmd --state': ran('not running\n', 252)
				}),
				read: conf('ENABLED=yes')
			})
		).toBeNull();
	});
	it('asks only these commands, never sudo, ufw status or nft', async () => {
		const asked: string[] = [];
		await probeFirewall({
			run: async (cmd, args) => (asked.push([cmd, ...args].join(' ')), null),
			read: conf(null)
		});
		expect(asked.sort()).toEqual(['firewall-cmd --state', 'systemctl is-active ufw']);
	});
});

describe('the probe the panel reads', () => {
	beforeEach(() => {
		forgetProbe();
		delete process.env.TSUNDOKU_FIREWALL_PROBE;
	});
	it('takes the e2e’s stand-in whatever the platform', async () => {
		expect(await firewallFound('linux', 0, { TSUNDOKU_FIREWALL_PROBE: 'ufw' })).toBe('ufw');
		expect(await firewallFound('windows', 0, { TSUNDOKU_FIREWALL_PROBE: 'firewalld' })).toBe(
			'firewalld'
		);
		expect(await firewallFound('linux', 0, { TSUNDOKU_FIREWALL_PROBE: 'none' })).toBeNull();
		expect(await firewallFound('linux', 0, { TSUNDOKU_FIREWALL_PROBE: 'nftables' })).toBeNull();
	});
	it('probes nothing off Linux', async () => {
		expect(await firewallFound('windows', 0, {})).toBeNull();
		expect(await firewallFound('other', 0, {})).toBeNull();
	});
	it('keeps one answer for 30 s, shared by every ask in that time', async () => {
		const a = firewallFound('linux', 1000, {});
		expect(firewallFound('linux', 1000 + PROBE_KEEP_MS - 1, {})).toBe(a);
		expect(firewallFound('linux', 1000 + PROBE_KEEP_MS, {})).not.toBe(a);
		// Whatever this box answers, it is a name or null, never a throw.
		expect([null, 'ufw', 'firewalld']).toContain(await a);
	});
	it('reads the kept answer without waiting: nothing until the probe settles, then its name', async () => {
		const slow = heldProbe(1000);
		const t = performance.now();
		expect(firewallKept('linux', 1000, {}, slow.probes)).toBeUndefined();
		expect(performance.now() - t).toBeLessThan(100);
		// The read started the probe, and the waiting ask inside the keep shares it.
		expect(slow.asked).toContain('systemctl is-active ufw');
		expect(firewallKept('linux', 1500, {}, slow.probes)).toBeUndefined();
		expect(await firewallFound('linux', 1500, {}, slow.probes)).toBe('ufw');
		expect(performance.now() - t).toBeGreaterThanOrEqual(900);
		expect(firewallKept('linux', 2000, {}, slow.probes)).toBe('ufw');
		// One probe for the whole keep.
		expect(slow.asked.filter((a) => a === 'systemctl is-active ufw')).toHaveLength(1);
	});
	it('reads the stand-in and the non-Linux null at once, as the waiting ask does', () => {
		expect(firewallKept('linux', 0, { TSUNDOKU_FIREWALL_PROBE: 'ufw' })).toBe('ufw');
		expect(firewallKept('windows', 0, { TSUNDOKU_FIREWALL_PROBE: 'firewalld' })).toBe('firewalld');
		expect(firewallKept('linux', 0, { TSUNDOKU_FIREWALL_PROBE: 'none' })).toBeNull();
		expect(firewallKept('windows', 0, {})).toBeNull();
		expect(firewallKept('other', 0, {})).toBeNull();
	});
	it('starts no probe for a read told not to, and still reads one kept', async () => {
		const slow = heldProbe(0);
		expect(firewallKept('linux', 1000, {}, { ...slow.probes, start: false })).toBeUndefined();
		expect(slow.asked).toEqual([]);
		await firewallFound('linux', 1000, {}, slow.probes);
		expect(firewallKept('linux', 2000, {}, { ...slow.probes, start: false })).toBe('ufw');
		expect(
			firewallKept('linux', 1000 + PROBE_KEEP_MS, {}, { ...slow.probes, start: false })
		).toBeUndefined();
		expect(slow.asked.filter((a) => a === 'systemctl is-active ufw')).toHaveLength(1);
	});
});

describe('the lines to copy', () => {
	it('carry the port and the home network, and nothing wider', () => {
		expect(firewallCommands(42143, '192.168.1.0/24')).toEqual({
			ufw: 'sudo ufw allow from 192.168.1.0/24 to any port 42143 proto tcp',
			firewalld:
				`sudo firewall-cmd --permanent --add-rich-rule='rule family="ipv4" source address="192.168.1.0/24" ` +
				`port port="42143" protocol="tcp" accept' && sudo firewall-cmd --reload`
		});
		expect(firewallCommands(4397, '10.0.0.0/16').ufw).toBe(
			'sudo ufw allow from 10.0.0.0/16 to any port 4397 proto tcp'
		);
	});
});

describe('the home network', () => {
	it('is the address and its netmask, as CIDR', () => {
		expect(networkOf('192.168.1.23', '255.255.255.0')).toBe('192.168.1.0/24');
		expect(networkOf('10.0.5.7', '255.255.0.0')).toBe('10.0.0.0/16');
		expect(networkOf('172.20.13.9', '255.255.240.0')).toBe('172.20.0.0/20');
		expect(networkOf('192.168.1.23', '255.255.255.255')).toBe('192.168.1.23/32');
		expect(networkOf('10.1.2.3', '0.0.0.0')).toBe('0.0.0.0/0');
	});
	it('is null for a mask that isn’t one run of ones, or no address', () => {
		expect(networkOf('192.168.1.23', '255.0.255.0')).toBeNull();
		expect(networkOf('192.168.1.23', 'ffff:ffff::')).toBeNull();
		expect(networkOf('nope', '255.255.255.0')).toBeNull();
	});

	const iface = (address: string, netmask: string): NetworkInterfaceInfo => ({
		address,
		netmask,
		family: 'IPv4',
		mac: '00:00:00:00:00:00',
		internal: false,
		cidr: null
	});
	it('reads the adapter that carries the address: a /24 and a /16', () => {
		const two = {
			wlan0: [iface('192.168.1.23', '255.255.255.0')],
			eth0: [iface('10.0.5.7', '255.255.0.0')]
		};
		expect(homeSubnet('192.168.1.23', two)).toBe('192.168.1.0/24');
		expect(homeSubnet('10.0.5.7', two)).toBe('10.0.0.0/16');
	});
	it('falls back to the private block when no adapter carries it or its mask can’t be read', () => {
		expect(homeSubnet('192.168.1.23', {})).toBe('192.168.0.0/16');
		expect(homeSubnet('172.20.1.2', { e: [iface('172.20.1.2', '255.0.255.0')] })).toBe(
			'172.16.0.0/12'
		);
		expect(homeSubnet('10.9.8.7', {})).toBe('10.0.0.0/8');
		expect(privateBlock('8.8.8.8')).toBeNull();
		expect(homeSubnet('8.8.8.8', {})).toBe('8.8.8.8/32');
	});
});

describe('whether a firewall may be in the way', () => {
	const at = {
		live: true,
		madeAt: 1000,
		reachedAt: null,
		paired: 0,
		now: 1000 + QUIET_MS,
		quiet: QUIET_MS
	};
	it('asks once a live code has waited its 30 s with nothing yet reaching the computer', () => {
		expect(noPhoneYet(at)).toBe(true);
		expect(noPhoneYet({ ...at, now: 1000 + QUIET_MS - 1 })).toBe(false);
	});
	it('says nothing once anything reached it, or no code waits', () => {
		expect(noPhoneYet({ ...at, reachedAt: 1000 })).toBe(false);
		expect(noPhoneYet({ ...at, reachedAt: 5000 })).toBe(false);
		expect(noPhoneYet({ ...at, live: false })).toBe(false);
		expect(noPhoneYet({ ...at, madeAt: null })).toBe(false);
	});
	it('says nothing on a settled computer: a reach before this code, or a paired phone', () => {
		// A phone reached an earlier code, then NEW CODES: the same firewall let it in.
		expect(noPhoneYet({ ...at, madeAt: 9000, reachedAt: 999, now: 9000 + QUIET_MS })).toBe(false);
		// Phones paired long ago, none open now, and a code kept past its 30 s.
		expect(noPhoneYet({ ...at, paired: 1 })).toBe(false);
		expect(noPhoneYet({ ...at, paired: 3, now: 1000 + 10 * QUIET_MS })).toBe(false);
	});
	it('waits 30 s unless the e2e shortens it', () => {
		expect(quietMs({})).toBe(30_000);
		expect(quietMs({ TSUNDOKU_FIREWALL_QUIET_MS: '4000' })).toBe(4000);
		for (const v of ['', '0', '-5', 'soon'])
			expect(quietMs({ TSUNDOKU_FIREWALL_QUIET_MS: v })).toBe(30_000);
	});
});

// A friend's local install, as wifi-db.spec.ts stands one up, for the panel's answer.
process.env.DATABASE_PATH = ':memory:';
process.env.TSUNDOKU_LOGIN = 'password';
process.env.TSUNDOKU_SERVE = 'local';
vi.mock('$env/dynamic/private', () => ({ env: process.env }));
const {
	UNSYNCED_KEEP_MS,
	addPaired,
	linkPaired,
	pairedCount,
	pairedDevices,
	pairing,
	signOutDevice
} = await import('$lib/server/pairing');
const { getDb } = await import('$lib/server/db');
/** A pairing never synced has no DEVICES row to SIGN OUT: removed by its label. */
const unpairUnsynced = (label: string) =>
	getDb().prepare(`DELETE FROM paired_devices WHERE device_id IS NULL AND label = ?`).run(label);
const { wifiAnswer } = await import('$lib/server/wifi');
const api = await import('../src/routes/api/wifi/+server');
type LanStatus = import('$lib/server/lan-listen').LanStatus;

describe('the panel’s answer (wifiAnswer)', () => {
	let status: LanStatus;
	(globalThis as { __tsundokuLan?: unknown }).__tsundokuLan = {
		status: () => status,
		setOn: async () => status,
		close: async () => {},
		port: 42143
	};
	const T0 = Date.now();
	beforeEach(() => {
		process.env.TSUNDOKU_FIREWALL_PROBE = 'ufw';
		status = {
			on: true,
			// An address no adapter of this machine carries: the block it is in.
			reach: { kind: 'home', address: '192.168.77.23', all: ['192.168.77.23'] },
			listening: ['192.168.77.23:42143'],
			changed: null,
			error: null,
			firstTime: false,
			reachedAt: null
		};
		pairing.fresh(T0);
	});

	it('names the firewall with the port and the home network', async () => {
		const w = (await wifiAnswer({ now: T0 }))!;
		expect(w.firewall).toMatchObject({ found: 'ufw', port: 42143, subnet: '192.168.0.0/16' });
		expect(w.firewall!.commands.ufw).toBe(
			'sudo ufw allow from 192.168.0.0/16 to any port 42143 proto tcp'
		);
	});
	it('asks about a firewall 30 s after the code, until a request comes in by Wi-Fi', async () => {
		expect((await wifiAnswer({ now: T0 + QUIET_MS - 1 }))!.noPhoneYet).toBe(false);
		expect((await wifiAnswer({ now: T0 + QUIET_MS }))!.noPhoneYet).toBe(true);
		status = { ...status, reachedAt: T0 + 5 };
		expect((await wifiAnswer({ now: T0 + QUIET_MS }))!.noPhoneYet).toBe(false);
		// A used code waits for no one.
		status = { ...status, reachedAt: null };
		pairing.redeem(pairing.current()!.code, T0 + 10, 'Phone');
		expect((await wifiAnswer({ now: T0 + QUIET_MS }))!.noPhoneYet).toBe(false);
	});
	it('asks nothing once a phone reached this computer before the code now up', async () => {
		status = { ...status, reachedAt: T0 - 60_000 };
		pairing.fresh(T0);
		expect((await wifiAnswer({ now: T0 + 10 * QUIET_MS }))!.noPhoneYet).toBe(false);
	});
	it('asks nothing of a computer a phone is paired with, even on new listeners', async () => {
		const token = addPaired({ label: 'Phone', address: '192.168.77.40' }, T0 - 86_400_000);
		linkPaired(token, 'dev-firewall-paired');
		try {
			// reachedAt null: listeners opened since, and no phone tab open now.
			expect((await wifiAnswer({ now: T0 + QUIET_MS }))!.noPhoneYet).toBe(false);
		} finally {
			signOutDevice('dev-firewall-paired');
		}
		expect((await wifiAnswer({ now: T0 + QUIET_MS }))!.noPhoneYet).toBe(true);
	});
	describe('SETTINGS’ load, which never waits for the probe', () => {
		const platform = process.env.TSUNDOKU_FIREWALL_PLATFORM;
		beforeEach(() => {
			forgetProbe();
			delete process.env.TSUNDOKU_FIREWALL_PROBE;
			process.env.TSUNDOKU_FIREWALL_PLATFORM = 'linux';
			return () => {
				if (platform === undefined) delete process.env.TSUNDOKU_FIREWALL_PLATFORM;
				else process.env.TSUNDOKU_FIREWALL_PLATFORM = platform;
				forgetProbe();
			};
		});
		it('answers before a slow probe with the general line, and the poll then names it', async () => {
			const slow = heldProbe(1500);
			const t = performance.now();
			const w = (await wifiAnswer({ now: T0, wait: false, probes: slow.probes }))!;
			expect(performance.now() - t).toBeLessThan(500);
			// The help block is drawn (its port and lines), with the general line.
			expect(w.firewall).toMatchObject({ platform: 'linux', found: null, port: 42143 });
			// The load did start the probe the poll reads.
			expect(slow.asked).toContain('systemctl is-active ufw');
			const poll = (await wifiAnswer({ now: T0 + 5000, probes: slow.probes }))!;
			expect(performance.now() - t).toBeGreaterThanOrEqual(1400);
			expect(poll.firewall!.found).toBe('ufw');
			// A load after it settled draws the name at once, from the same probe.
			const again = (await wifiAnswer({ now: T0 + 6000, wait: false, probes: slow.probes }))!;
			expect(again.firewall!.found).toBe('ufw');
			expect(slow.asked.filter((a) => a === 'systemctl is-active ufw')).toHaveLength(1);
		});
		it('starts no probe with WI-FI off, where no line is drawn and no poll runs', async () => {
			status = { ...status, on: false };
			const slow = heldProbe(0);
			const w = (await wifiAnswer({ now: T0, wait: false, probes: slow.probes }))!;
			expect(w.on).toBe(false);
			expect(w.firewall!.found).toBeNull();
			expect(slow.asked).toEqual([]);
			// ON, a press, waits for the probe and names what it found.
			status = { ...status, on: true };
			expect(
				(await wifiAnswer({ now: T0, fresh: true, probes: slow.probes }))!.firewall!.found
			).toBe('ufw');
			expect(slow.asked).toContain('systemctl is-active ufw');
		});
	});
	it('asks nothing of a computer a phone paired with and never checked in from', async () => {
		// Redeemed the code (a 303 to /welcome), then closed before
		// /api/devices/sync: a row with no device_id, and no DEVICES entry.
		// No other pairing in this database: the row below is the only proof.
		expect(pairedCount()).toBe(0);
		addPaired({ label: 'Phone never synced', address: '192.168.77.41' }, T0 - 60_000);
		try {
			expect(pairedDevices().size).toBe(0);
			expect(pairedCount()).toBe(1);
			// reachedAt null: OFF and ON since, and the code past its wait.
			expect((await wifiAnswer({ now: T0 + QUIET_MS }))!.noPhoneYet).toBe(false);
			expect((await wifiAnswer({ now: T0 + 10 * QUIET_MS }))!.noPhoneYet).toBe(false);
		} finally {
			unpairUnsynced('Phone never synced');
		}
		// The control: with the row gone, the same answer asks.
		expect(pairedCount()).toBe(0);
		expect((await wifiAnswer({ now: T0 + QUIET_MS }))!.noPhoneYet).toBe(true);
	});
	it('asks again once a pairing never synced is pruned, unseen for a month', async () => {
		expect(pairedCount()).toBe(0);
		addPaired(
			{ label: 'Phone never synced, long gone', address: '192.168.77.44' },
			T0 - UNSYNCED_KEEP_MS - 60_000
		);
		const token = addPaired(
			{ label: 'Phone synced, long gone', address: '192.168.77.45' },
			T0 - UNSYNCED_KEEP_MS - 60_000
		);
		linkPaired(token, 'dev-firewall-long-gone');
		const rows = () =>
			(getDb().prepare(`SELECT COUNT(*) AS n FROM paired_devices`).get() as { n: number }).n;
		expect(rows()).toBe(2);
		try {
			// The checked-in phone stays, and keeps the line away.
			expect((await wifiAnswer({ now: T0 + QUIET_MS }))!.noPhoneYet).toBe(false);
			expect(pairedCount()).toBe(1);
		} finally {
			signOutDevice('dev-firewall-long-gone');
		}
		// The unsynced one was pruned by that count: nothing keeps the line away now.
		expect(pairedCount()).toBe(0);
		expect((await wifiAnswer({ now: T0 + QUIET_MS }))!.noPhoneYet).toBe(true);
	});
	it('counts every pairing, synced or not', () => {
		const before = pairedCount();
		const token = addPaired({ label: 'Phone counted, synced', address: '192.168.77.42' }, T0);
		linkPaired(token, 'dev-firewall-counted');
		addPaired({ label: 'Phone counted, never synced', address: '192.168.77.43' }, T0);
		try {
			expect(pairedCount()).toBe(before + 2);
			expect(pairedDevices().size).toBe(before + 1);
		} finally {
			signOutDevice('dev-firewall-counted');
			unpairUnsynced('Phone counted, never synced');
		}
		expect(pairedCount()).toBe(before);
	});
	it('names nothing with no home address', async () => {
		status = { ...status, reach: { kind: 'none' }, listening: [] };
		const w = (await wifiAnswer({ now: T0 }))!;
		expect(w.firewall).toBeNull();
		expect(w.noPhoneYet).toBe(false);
	});
	it('gives a phone over Wi-Fi none of it', async () => {
		const res = await api.GET({ locals: { via: 'lan' } } as never);
		const body = await res.json();
		expect(body.firewall).toBeNull();
		expect(body.noPhoneYet).toBe(false);
		const local = await (await api.GET({ locals: { via: 'local' } } as never)).json();
		expect(local.firewall.found).toBe('ufw');
	});
});
