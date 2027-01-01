import { spawn } from 'node:child_process';
import { createHash, pbkdf2 } from 'node:crypto';
import { once } from 'node:events';
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync
} from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { basename, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	COMPONENTS,
	PLATFORMS,
	checkPins,
	fetchPinned,
	ownFileName,
	readPins,
	type ComponentName,
	type Pin,
	type Platform
} from '../ops/release/pins.ts';

/**
 * The pinned archives a release carries, fetched and checked against their
 * SHA-256 (doc/RELEASE.md, "Pinned"): the module the build fetches through,
 * and `yarn run release --fetch-only`, which checks every pin and builds
 * nothing. Every archive here is served by this file's own server on
 * 127.0.0.1, and every child runs behind a proxy of this file's own that
 * refuses whatever is not loopback, so no case can reach a real host, the
 * committed pins' included.
 */
const root = fileURLToPath(new URL('../', import.meta.url));
// Under the worktree's temp/, not /tmp: /tmp is RAM on the workstation.
mkdirSync(join(root, 'temp'), { recursive: true });
const world = mkdtempSync(join(root, 'temp', 'release-pins-'));
const releaseDir = join(world, 'release');
const bin = join(world, 'bin');
const standInLog = join(world, 'stand-ins.log');

// ---- the server: archives, a 404, wrong bytes, a redirect and a cut body ----------------

/** A few KB that only `name` gives, so every file has its own sum. */
const bytesFor = (name: string) =>
	Buffer.concat(
		Array.from({ length: 128 }, (_, i) => createHash('sha256').update(`${name}:${i}`).digest())
	);
const sumOf = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

const requests = new Map<string, number>();
const asked = () => Object.fromEntries(requests);
let site: Server;
let origin = '';

/** What the 'held' route waits on before the rest of its body. */
let held = Promise.resolve();

/** A port nothing listens on: taken from the OS, then let go. */
let refusedPort = 0;

// ---- the fence: a proxy that answers every CONNECT with a 502 and records it -----------

let fence: Server;
let fenceUrl = '';
const fenced: string[] = [];

beforeAll(async () => {
	site = createServer((req, res) => {
		const url = req.url ?? '/';
		requests.set(url, (requests.get(url) ?? 0) + 1);
		const { pathname, searchParams } = new URL(url, 'http://site');
		const [, route, name = ''] = pathname.split('/');
		if (route === 'files') return res.end(bytesFor(decodeURIComponent(name)));
		if (route === 'wrong') return res.end(bytesFor(`wrong:${decodeURIComponent(name)}`));
		// GitHub's release downloads answer this way: a 302 to a name of the host's own.
		if (route === 'moved') {
			res.writeHead(302, { location: `/blob?for=${name}` });
			return res.end();
		}
		if (route === 'blob') return res.end(bytesFor(searchParams.get('for') ?? ''));
		// A host that took the request and never answers.
		if (route === 'silent') return;
		// One that sends its headers and part of the body, then nothing, never closing.
		if (route === 'stall') {
			const bytes = bytesFor(decodeURIComponent(name));
			res.writeHead(200, { 'content-length': String(bytes.length) });
			return res.write(bytes.subarray(0, bytes.length / 2));
		}
		// Headers, a few bytes and the close in one write: the body has failed by the
		// time its first read is asked.
		if (route === 'torn') {
			req.socket.end('HTTP/1.1 200 OK\r\ncontent-length: 4096\r\nconnection: close\r\n\r\nabc');
			return;
		}
		// The first half at once, the second once the case lets it go.
		if (route === 'held') {
			const bytes = bytesFor(decodeURIComponent(name));
			res.writeHead(200, { 'content-length': String(bytes.length) });
			res.write(bytes.subarray(0, bytes.length / 2));
			void held.then(() => res.end(bytes.subarray(bytes.length / 2)));
			return;
		}
		if (route === 'cut') {
			const bytes = bytesFor(decodeURIComponent(name));
			res.writeHead(200, { 'content-length': String(bytes.length * 4) });
			// Part of the promised length, then the connection drops.
			return res.write(bytes, () => res.destroy());
		}
		res.writeHead(404);
		res.end('not here');
	});
	await new Promise<void>((ok) => site.listen(0, '127.0.0.1', ok));
	origin = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;

	// A 502, never a socket closed without an answer: undici sends the CONNECT
	// again and again to one of those, and the fetch never settles.
	fence = createServer((req, res) => {
		fenced.push(req.headers.host ?? req.url ?? '?');
		res.writeHead(502);
		res.end();
	});
	fence.on('connect', (req, socket) => {
		fenced.push(req.url ?? '?');
		socket.end('HTTP/1.1 502 Bad Gateway\r\ncontent-length: 0\r\n\r\n');
	});
	await new Promise<void>((ok) => fence.listen(0, '127.0.0.1', ok));
	fenceUrl = `http://127.0.0.1:${(fence.address() as AddressInfo).port}`;

	// Only once every server of this file listens: a port a listening server holds
	// is never handed out again, so no later listen(0) here can be given this one.
	const taken = createServer();
	await new Promise<void>((ok) => taken.listen(0, '127.0.0.1', ok));
	refusedPort = (taken.address() as AddressInfo).port;
	await new Promise<void>((ok) => taken.close(() => ok()));

	// The build's first steps, standing in: each says it was called and fails, so
	// a check that reached any of them leaves its name in the log and stops there.
	mkdirSync(bin);
	for (const name of ['go', 'git', 'yarn']) {
		writeFileSync(join(bin, name), `#!/bin/sh\necho "${name} $*" >> '${standInLog}'\nexit 1\n`);
		chmodSync(join(bin, name), 0o755);
	}
});

afterAll(async () => {
	for (const server of [site, fence]) {
		if (!server) continue;
		server.closeAllConnections();
		await new Promise<void>((ok) => server.close(() => ok()));
	}
	rmSync(world, { recursive: true, force: true });
});

beforeEach(() => {
	requests.clear();
	fenced.length = 0;
	rmSync(standInLog, { force: true });
	rmSync(releaseDir, { recursive: true, force: true });
});

// ---- pins ---------------------------------------------------------------------------------

type Route =
	| 'files'
	| 'missing'
	| 'wrong'
	| 'moved'
	| 'cut'
	| 'refused'
	| 'silent'
	| 'stall'
	| 'held'
	| 'torn';

/** A pin whose sum is `name`'s good bytes, served the way `route` serves. */
const pin = (route: Route, name: string): Pin => ({
	url:
		route === 'refused'
			? `http://127.0.0.1:${refusedPort}/files/${name}`
			: `${origin}/${route}/${name}`,
	sha256: sumOf(bytesFor(name))
});
const fileName = (component: ComponentName, platform: Platform) =>
	`${component}-${platform}.${platform === 'win-x64' ? 'zip' : 'tar.gz'}`;

/** Every pin good, but those `routes` names otherwise. */
const pinsOf = (routes: Partial<Record<`${ComponentName} ${Platform}`, Route>> = {}) =>
	Object.fromEntries(
		COMPONENTS.map((component) => [
			component,
			{
				version: '1.0',
				licence: 'MIT',
				...Object.fromEntries(
					PLATFORMS.map((platform) => [
						platform,
						pin(routes[`${component} ${platform}`] ?? 'files', fileName(component, platform))
					])
				)
			}
		])
	) as Record<ComponentName, { version: string; licence: string } & Record<Platform, Pin>>;

let pinsFiles = 0;
/** Written as versions.json is: a `$comment` first, then the components. */
const writePins = (pins: object) => {
	const file = join(world, `pins-${++pinsFiles}.json`);
	writeFileSync(
		file,
		JSON.stringify({ $comment: 'What a made-up release carries.', ...pins }, null, '\t')
	);
	return file;
};

const ORDER = COMPONENTS.flatMap((c) => PLATFORMS.map((p) => `${c} ${p}`));

// ---- the children -------------------------------------------------------------------------

/** What every child runs with: the stand-ins first, its own RELEASE_DIR, and the fence. */
const childEnv = (): NodeJS.ProcessEnv => ({
	...process.env,
	PATH: `${bin}:${process.env.PATH}`,
	RELEASE_DIR: releaseDir,
	NODE_NO_WARNINGS: '1',
	// Without this Node's fetch ignores the proxy variables and asks the host itself.
	NODE_USE_ENV_PROXY: '1',
	// All four: the shell exports them, at a proxy that would carry the request out.
	HTTP_PROXY: fenceUrl,
	HTTPS_PROXY: fenceUrl,
	http_proxy: fenceUrl,
	https_proxy: fenceUrl,
	NO_PROXY: '127.0.0.1',
	no_proxy: '127.0.0.1'
});

type Ran = { code: number | null; lines: string[]; all: string };

/**
 * Node in a child, asynchronously: the server answers on this process's own
 * event loop, which a synchronous spawn would block until undici gave up.
 * `env` is laid over `childEnv()`; a variable set to undefined is left out.
 */
async function node(argv: string[], limit = 20_000, env: NodeJS.ProcessEnv = {}): Promise<Ran> {
	const child = spawn(process.execPath, argv, {
		cwd: root,
		env: { ...childEnv(), ...env },
		stdio: ['ignore', 'pipe', 'pipe']
	});
	let stdout = '';
	let stderr = '';
	child.stdout.on('data', (d) => (stdout += d));
	child.stderr.on('data', (d) => (stderr += d));
	let timer: NodeJS.Timeout | undefined;
	try {
		const [code] = (await Promise.race([
			once(child, 'close'),
			new Promise((_, no) => {
				timer = setTimeout(
					() => no(new Error(`node ${argv.join(' ')} still running after ${limit} ms`)),
					limit
				);
			})
		])) as [number | null];
		const lines = [...stdout.split('\n'), ...stderr.split('\n')].filter(Boolean);
		return { code, lines, all: `${stdout}\n${stderr}` };
	} finally {
		clearTimeout(timer);
		if (child.pid && child.exitCode === null && child.signalCode === null)
			process.kill(child.pid, 'SIGKILL');
	}
}

/** `yarn run release …`, as the script runs it. */
const release = (...args: string[]) =>
	node(['--experimental-strip-types', 'ops/release/release.ts', ...args]);

const standIns = () => (existsSync(standInLog) ? readFileSync(standInLog, 'utf8') : '');
const leftUnder = (dir: string) => (existsSync(dir) ? readdirSync(dir) : []);
const scratch = () => mkdtempSync(join(world, 'dir-'));

// ---- the module ---------------------------------------------------------------------------

describe('a pinned download (fetchPinned)', () => {
	it('gets the file into an empty folder through a redirect, named after the pin’s URL, and checks it', async () => {
		const dir = scratch();
		const p = pin('moved', 'made-up-1.0-x64.tar.gz');
		const file = await fetchPinned(p, dir, { say: () => {} });
		expect(file).toBe(join(dir, 'made-up-1.0-x64.tar.gz'));
		expect(readdirSync(dir)).toEqual(['made-up-1.0-x64.tar.gz']);
		expect(sumOf(readFileSync(file))).toBe(p.sha256);
		expect(asked()).toEqual({
			'/moved/made-up-1.0-x64.tar.gz': 1,
			'/blob?for=made-up-1.0-x64.tar.gz': 1
		});
	});

	it('finds a file already in the folder and asks for nothing', async () => {
		const dir = scratch();
		const p = pin('files', 'kept.zip');
		await fetchPinned(p, dir, { say: () => {} });
		expect(asked()).toEqual({ '/files/kept.zip': 1 });
		expect(await fetchPinned(p, dir, { say: () => {} })).toBe(join(dir, 'kept.zip'));
		expect(asked()).toEqual({ '/files/kept.zip': 1 });
	});

	it('downloads the pinned file over a stale one of the same name, and says so', async () => {
		const dir = scratch();
		const p = pin('files', 'stale.zip');
		writeFileSync(join(dir, 'stale.zip'), bytesFor('an older release'));
		const said: string[] = [];
		expect(await fetchPinned(p, dir, { say: (l) => said.push(l) })).toBe(join(dir, 'stale.zip'));
		expect(sumOf(readFileSync(join(dir, 'stale.zip')))).toBe(p.sha256);
		expect(readdirSync(dir)).toEqual(['stale.zip']);
		expect(asked()).toEqual({ '/files/stale.zip': 1 });
		expect(said).toEqual([
			`  stale.zip is not the pinned file (SHA-256 ${sumOf(bytesFor('an older release'))}): downloading it again`
		]);
	});

	it('fails once, naming both sums, when the download over a stale file is not the pinned one either', async () => {
		const dir = scratch();
		const p = pin('wrong', 'stale.zip');
		writeFileSync(join(dir, 'stale.zip'), bytesFor('an older release'));
		const failed = await fetchPinned(p, dir, { say: () => {} }).then(
			() => null,
			(e: Error) => e.message
		);
		expect(failed).toBe(
			`${p.url}: SHA-256 ${sumOf(bytesFor('wrong:stale.zip'))}, pinned ${p.sha256}`
		);
		expect(readdirSync(dir)).toEqual([]);
		expect(asked()).toEqual({ '/wrong/stale.zip': 1 });
	});

	it.each([
		['missing', '404'],
		['refused', 'ECONNREFUSED'],
		['cut', 'cut short']
	] as const)(
		'refuses a %s download, naming its URL and why, and leaves no file and no .part',
		async (route, why) => {
			const dir = scratch();
			const p = pin(route, 'gone.tar.xz');
			const failed = await fetchPinned(p, dir, { say: () => {} }).then(
				() => null,
				(e: Error) => e.message
			);
			expect(failed).toContain(p.url);
			expect(failed).toContain(why);
			expect(readdirSync(dir)).toEqual([]);
		}
	);

	it('refuses bytes whose sum is not the pin’s, naming both sums, and keeps no file', async () => {
		const dir = scratch();
		const p = pin('wrong', 'swapped.zip');
		const failed = await fetchPinned(p, dir, { say: () => {} }).then(
			() => null,
			(e: Error) => e.message
		);
		expect(failed).toContain(p.url);
		expect(failed).toContain(p.sha256);
		expect(failed).toContain(sumOf(bytesFor('wrong:swapped.zip')));
		expect(readdirSync(dir)).toEqual([]);
		expect(asked()).toEqual({ '/wrong/swapped.zip': 1 });
	});

	it.each([
		['a host that never answers', 'silent'],
		['a body that stops and never ends', 'stall']
	] as const)(
		'gives up on %s at the pin’s deadline, naming its URL, and leaves no file and no .part',
		async (_, route) => {
			const dir = scratch();
			const p = pin(route, 'stalled.tar.xz');
			const started = performance.now();
			const failed = await fetchPinned(p, dir, { say: () => {}, deadlineMs: 300 }).then(
				() => null,
				(e: Error) => e.message
			);
			expect(performance.now() - started).toBeLessThan(3_000);
			expect(failed).toBe(`${p.url}: no whole file within 300 ms (each pin's deadline)`);
			expect(readdirSync(dir)).toEqual([]);
			expect(asked()).toEqual({ [`/${route}/stalled.tar.xz`]: 1 });
		}
	);

	it('lets a write the disk refuses go up as the disk’s own error, never as a cut', async () => {
		const dir = scratch();
		chmodSync(dir, 0o555);
		try {
			const p = pin('files', 'unwritable.zip');
			const failed = await fetchPinned(p, dir, { say: () => {} }).then(
				() => null,
				(e: NodeJS.ErrnoException) => e
			);
			expect(failed?.code).toBe('EACCES');
			expect(failed?.message).not.toContain('cut short');
		} finally {
			chmodSync(dir, 0o755);
		}
		expect(readdirSync(dir)).toEqual([]);
	});

	it('removes a part whose file is made only after the body failed', async () => {
		const dir = scratch();
		const p = pin('torn', 'torn.tar.xz');
		// Every thread of libuv's pool busy a moment, so the part's open waits behind
		// them and its file appears after the failure, not before it.
		const threads = Number(process.env.UV_THREADPOOL_SIZE) || 4;
		const busy = Array.from(
			{ length: threads * 2 },
			() => new Promise((ok) => pbkdf2('x', 'y', 300_000, 32, 'sha256', ok))
		);
		const failed = await fetchPinned(p, dir, { say: () => {} }).then(
			() => null,
			(e: Error) => e.message
		);
		await Promise.all(busy);
		expect(failed).toContain(`${p.url}: cut short`);
		expect(readdirSync(dir)).toEqual([]);
	});

	it('writes the body to its .part as it comes, not once it is whole', async () => {
		const dir = scratch();
		const p = pin('held', 'streamed.tar.xz');
		const half = bytesFor('streamed.tar.xz').length / 2;
		let letGo = () => {};
		held = new Promise<void>((ok) => (letGo = ok));
		try {
			const got = fetchPinned(p, dir, { say: () => {} });
			await vi.waitFor(
				() => expect(statSync(join(dir, 'streamed.tar.xz.part')).size).toBeGreaterThanOrEqual(half),
				{ timeout: 3_000, interval: 10 }
			);
			expect(readdirSync(dir)).toEqual(['streamed.tar.xz.part']);
			letGo();
			expect(await got).toBe(join(dir, 'streamed.tar.xz'));
		} finally {
			letGo();
		}
		expect(readdirSync(dir)).toEqual(['streamed.tar.xz']);
		expect(sumOf(readFileSync(join(dir, 'streamed.tar.xz')))).toBe(p.sha256);
	});
});

describe('a pins file (readPins)', () => {
	it('takes the four components by name, past the $comment, each on both platforms', () => {
		const pins = pinsOf();
		const read = readPins(writePins({ ...pins, fpcalc: { version: 'not ours' } }));
		expect(Object.keys(read)).toEqual(['node', 'jre', 'flaresolverr', 'ffmpeg']);
		for (const c of COMPONENTS) expect(read[c]).toEqual(pins[c]);
	});

	it('reads the committed ops/release/versions.json', () => {
		const read = readPins(join(root, 'ops/release/versions.json'));
		for (const c of COMPONENTS)
			for (const p of PLATFORMS) expect(read[c][p].url, `${c} ${p}`).toMatch(/^https:\/\//);
	});

	it('refuses a file missing a component or a platform’s pin', () => {
		const noJre: Partial<ReturnType<typeof pinsOf>> = pinsOf();
		delete noJre.jre;
		expect(() => readPins(writePins(noJre))).toThrow(/: no jre$/);
		const pins = pinsOf();
		const winOnly: Partial<(typeof pins)['ffmpeg']> = { ...pins.ffmpeg };
		delete winOnly['linux-x64'];
		expect(() => readPins(writePins({ ...pins, ffmpeg: winOnly }))).toThrow(
			/: ffmpeg linux-x64 has no url/
		);
	});

	it('refuses a component with no version, which publishing and the site read', () => {
		const pins = pinsOf();
		const unversioned: Partial<(typeof pins)['flaresolverr']> = { ...pins.flaresolverr };
		delete unversioned.version;
		expect(() => readPins(writePins({ ...pins, flaresolverr: unversioned }))).toThrow(
			/: flaresolverr has no version$/
		);
	});

	// The URL's last segment is decoded after it is taken, so an encoded slash
	// climbs out of the folder the file is joined onto.
	it.each([
		['an encoded slash', '..%2Fcache%2Fx.zip', '"../cache/x.zip", which is not a file name'],
		['an encoded backslash', 'a%5Cb.zip', '"a\\\\b.zip", which is not a file name'],
		['an encoded ..', '%2E%2E', '"", which is not a file name'],
		['nothing after the host', '', '"", which is not a file name'],
		['a folder', 'nested/', 'ends in a folder, "/files/nested/", not a file'],
		['an escape that does not decode', 'x%E0%A4%A.zip', 'does not read: URI malformed']
	])('refuses a pin whose URL gives no file name of its own: %s', (_, tail, why) => {
		const pins = pinsOf();
		pins.flaresolverr['win-x64'].url = tail === '' ? `${origin}/` : `${origin}/files/${tail}`;
		const thrown = (() => {
			try {
				readPins(writePins(pins));
			} catch (e) {
				return (e as Error).message;
			}
		})();
		expect(thrown).toContain('flaresolverr win-x64');
		expect(thrown).toContain(why);
	});

	it('takes a kept name as a file of its own only inside its folder', () => {
		for (const name of ['', '.', '..', '../cache/x.zip', 'a\\b.zip', 'a/b.zip'])
			expect(ownFileName(name), JSON.stringify(name)).toBe(false);
		for (const name of ['flaresolverr_windows_x64.zip', 'node-v24.16.0-linux-x64.tar.xz', '..zip'])
			expect(ownFileName(name), name).toBe(true);
	});

	it('refuses two pins that would download to one file name', () => {
		const pins = pinsOf();
		pins.jre['linux-x64'] = { ...pin('files', fileName('node', 'win-x64')) };
		pins.jre['linux-x64'].url = pins.jre['linux-x64'].url.replace('/files/', '/files/other/');
		expect(() => readPins(writePins(pins))).toThrow(fileName('node', 'win-x64'));
	});
});

describe('every pin, checked (checkPins)', () => {
	it('fetches and checks all eight, each component on both platforms, in order', async () => {
		const parent = scratch();
		// What its folder holds as each result comes: one fresh folder, and no archive
		// kept past its check.
		const held: string[][] = [];
		const results = await checkPins(pinsOf(), parent, () =>
			held.push(readdirSync(parent).flatMap((d) => readdirSync(join(parent, d))))
		);
		expect(held).toEqual(Array(8).fill([]));
		expect(readdirSync(parent)).toEqual([]);
		expect(results.map((r) => `${r.component} ${r.platform}`)).toEqual(ORDER);
		for (const r of results) {
			expect(r.failure, `${r.component} ${r.platform}`).toBeUndefined();
			expect(r.sha256).toBe(sumOf(bytesFor(fileName(r.component, r.platform))));
		}
		expect(Object.values(asked())).toEqual(Array(8).fill(1));
	});

	it('reports a 404 on one platform and a mismatch on the other in one pass', async () => {
		const results = await checkPins(
			pinsOf({ 'jre win-x64': 'missing', 'jre linux-x64': 'wrong' }),
			scratch()
		);
		expect(results.map((r) => `${r.component} ${r.platform}`)).toEqual(ORDER);
		const failed = results.filter((r) => r.failure);
		expect(failed.map((r) => `${r.component} ${r.platform}`)).toEqual([
			'jre win-x64',
			'jre linux-x64'
		]);
		expect(failed[0].failure).toContain('404');
		expect(failed[1].failure).toContain(sumOf(bytesFor('wrong:jre-linux-x64.tar.gz')));
		// The pins after them were still fetched.
		expect(asked()['/files/ffmpeg-linux-x64.tar.gz']).toBe(1);
	});

	it('gives up on a stalled pin at the deadline it is given, and still checks the rest', async () => {
		const started = performance.now();
		const results = await checkPins(pinsOf({ 'jre win-x64': 'stall' }), scratch(), undefined, {
			deadlineMs: 300
		});
		expect(performance.now() - started).toBeLessThan(3_000);
		expect(results.map((r) => `${r.component} ${r.platform}`)).toEqual(ORDER);
		const failed = results.filter((r) => r.failure);
		expect(failed.map((r) => `${r.component} ${r.platform}`)).toEqual(['jre win-x64']);
		expect(failed[0].failure).toBe("no whole file within 300 ms (each pin's deadline)");
		expect(Object.values(asked())).toEqual(Array(8).fill(1));
	});

	it('fetches a file again from its host though the folder it is given already holds it', async () => {
		const parent = scratch();
		const name = fileName('node', 'linux-x64');
		writeFileSync(join(parent, name), bytesFor(name));
		const results = await checkPins(pinsOf(), parent);
		expect(results.every((r) => !r.failure)).toBe(true);
		expect(asked()[`/files/${name}`]).toBe(1);
		expect(readdirSync(parent)).toEqual([name]);
	});
});

// ---- the script ---------------------------------------------------------------------------

/** The line naming one pin, by its component and platform. */
const lineOf = (ran: Ran, component: string, platform: string) =>
	ran.lines.find((l) => new RegExp(`\\b${component} +${platform}\\b`).test(l)) ?? '';

describe('yarn run release --fetch-only', () => {
	it('checks every pin, prints one line each and the count, exits 0, and builds nothing', async () => {
		const pins = pinsOf({ 'jre linux-x64': 'moved' });
		const ran = await release('--fetch-only', '--pins', writePins(pins));
		expect(ran.code, ran.all).toBe(0);
		for (const c of COMPONENTS)
			for (const p of PLATFORMS) {
				const line = lineOf(ran, c, p);
				expect(line, `${c} ${p}\n${ran.all}`).toMatch(/^\s+matched\b/);
				expect(line).toContain(fileName(c, p));
				expect(line).toContain(pins[c][p].sha256);
			}
		expect(ran.lines.filter((l) => /^\s+matched\b/.test(l))).toHaveLength(8);
		expect(ran.all).toMatch(/8 pinned archives: 8 matched/);
		// Not one of the build's first steps ran, and nothing was left behind.
		expect(standIns()).toBe('');
		expect(leftUnder(releaseDir)).toEqual([]);
		// Each asked for once, the redirect's target included, and nothing beyond loopback.
		expect(Object.keys(asked())).toHaveLength(9);
		expect(Object.values(asked()).every((n) => n === 1)).toBe(true);
		expect(fenced).toEqual([]);
	}, 30_000);

	it('names a 404, a mismatch, a refused connection and a cut body, checks the rest, and exits 1', async () => {
		const pins = pinsOf({
			'node win-x64': 'missing',
			'jre linux-x64': 'wrong',
			'flaresolverr win-x64': 'refused',
			'ffmpeg linux-x64': 'cut'
		});
		const ran = await release('--fetch-only', '--pins', writePins(pins));
		expect(ran.code, ran.all).toBe(1);
		const failed: Record<string, string> = {
			'node win-x64': '404',
			'jre linux-x64': pins.jre['linux-x64'].sha256,
			'flaresolverr win-x64': 'ECONNREFUSED',
			'ffmpeg linux-x64': 'cut short'
		};
		for (const c of COMPONENTS)
			for (const p of PLATFORMS) {
				const line = lineOf(ran, c, p);
				const why = failed[`${c} ${p}`];
				if (why) {
					expect(line, `${c} ${p}\n${ran.all}`).toMatch(/^\s+FAILED\b/);
					expect(line).toContain(pins[c][p].url);
					expect(line).toContain(why);
				} else {
					expect(line, `${c} ${p}\n${ran.all}`).toMatch(/^\s+matched\b/);
					expect(line).toContain(pins[c][p].sha256);
				}
			}
		expect(lineOf(ran, 'jre', 'linux-x64')).toContain(
			sumOf(bytesFor('wrong:jre-linux-x64.tar.gz'))
		);
		expect(ran.all).toMatch(/8 pinned archives: 4 matched, 4 FAILED/);
		expect(standIns()).toBe('');
		expect(leftUnder(releaseDir)).toEqual([]);
		expect(fenced).toEqual([]);
	}, 30_000);

	// Each refusal is asserted by its own sentence: the usage line printed under
	// every one of them names both --fetch-only and --pins.
	it.each([
		['a version', ['2026.01.01']],
		['--ref', ['--ref', 'HEAD']],
		['--platform', ['--platform', 'win-x64']]
	])(
		'refuses %s beside it, so nobody takes one platform or one version for every pin',
		async (_, extra) => {
			const ran = await release('--fetch-only', '--pins', writePins(pinsOf()), ...extra);
			expect(ran.code, ran.all).toBe(2);
			expect(ran.all).toContain('it takes no version, --ref or --platform');
			expect(standIns()).toBe('');
			expect(asked()).toEqual({});
			// A guard that cannot fail here: every pin is loopback, which NO_PROXY keeps
			// off the fence. It would catch a refusal that came after a fetch of the
			// committed pins.
			expect(fenced).toEqual([]);
		},
		30_000
	);

	it('refuses --pins with no file', async () => {
		const ran = await release('--fetch-only', '--pins');
		expect(ran.code, ran.all).toBe(2);
		expect(ran.all).toContain('--pins needs a file.');
		expect(asked()).toEqual({});
		expect(fenced).toEqual([]);
		// A guard that cannot fail here: --fetch-only never reaches go, git or yarn. It
		// would catch a fetch-only path that started the build's first steps.
		expect(standIns()).toBe('');
	}, 30_000);

	it('refuses --pins in a build before anything of the build starts', async () => {
		const ran = await release('2026.01.01', '--pins', writePins(pinsOf()));
		expect(ran.code, ran.all).toBe(2);
		expect(ran.all).toContain('--pins is read only with --fetch-only');
		expect(standIns()).toBe('');
		expect(leftUnder(releaseDir)).toEqual([]);
		// A guard that cannot fail here: a build fetches nothing before its platform
		// loop, and go stops it first. It would catch a refusal that came after a
		// fetch of the committed pins.
		expect(fenced).toEqual([]);
	}, 30_000);

	it.each([
		[
			'a pins file that is not JSON',
			() => {
				const file = join(world, 'torn.json');
				writeFileSync(file, '{ "node": ');
				return file;
			},
			/^The check could not run: .*JSON/
		],
		[
			'a pins file with no jre',
			() => {
				const noJre: Partial<ReturnType<typeof pinsOf>> = pinsOf();
				delete noJre.jre;
				return writePins(noJre);
			},
			/^The check could not run: .*: no jre$/
		]
	])(
		'exits 1 on %s: the check could not run, and nothing was fetched or kept',
		async (_, write, line) => {
			const ran = await release('--fetch-only', '--pins', write());
			expect(ran.code, ran.all).toBe(1);
			expect(
				ran.lines.filter((l) => line.test(l)),
				ran.all
			).toHaveLength(1);
			expect(ran.all).not.toMatch(/pinned archives:/);
			expect(leftUnder(releaseDir)).toEqual([]);
			expect(standIns()).toBe('');
			expect(asked()).toEqual({});
			expect(fenced).toEqual([]);
		},
		30_000
	);

	it('refuses a pin whose URL climbs into the build’s cache, and leaves the cache as it was', async () => {
		const cache = join(releaseDir, 'cache');
		mkdirSync(cache, { recursive: true });
		writeFileSync(join(cache, 'x.zip'), bytesFor('a build’s own'));
		const pins = pinsOf();
		// Kept as ../cache/x.zip, which the check's fetch-* folder resolves into the cache.
		pins.flaresolverr['win-x64'].url = `${origin}/files/..%2Fcache%2Fx.zip`;
		const ran = await release('--fetch-only', '--pins', writePins(pins));
		expect(ran.code, ran.all).toBe(1);
		expect(
			ran.lines.filter((l) =>
				/^The check could not run: .*flaresolverr win-x64's URL ends in "\.\.\/cache\/x\.zip"/.test(
					l
				)
			),
			ran.all
		).toHaveLength(1);
		expect(readdirSync(cache)).toEqual(['x.zip']);
		expect(readFileSync(join(cache, 'x.zip'))).toEqual(bytesFor('a build’s own'));
		expect(leftUnder(releaseDir)).toEqual(['cache']);
		expect(asked()).toEqual({});
		expect(fenced).toEqual([]);
	}, 30_000);

	// `yarn run` starts the script in the package root; the folder the command was
	// typed in is INIT_CWD. Vitest's own environment carries one when yarn or npx
	// started it, so each case sets it or leaves it out.
	const SCRIPT = ['--experimental-strip-types', 'ops/release/release.ts'];

	it('reads a relative --pins from the folder it was typed in, yarn’s INIT_CWD', async () => {
		const file = writePins(pinsOf());
		const ran = await node([...SCRIPT, '--fetch-only', '--pins', basename(file)], 20_000, {
			INIT_CWD: world
		});
		expect(ran.code, ran.all).toBe(0);
		expect(ran.lines[0]).toBe(
			`Every pinned archive in ${file}, downloaded from its host and checked:`
		);
		expect(ran.all).toMatch(/8 pinned archives: 8 matched\./);
		expect(fenced).toEqual([]);
	}, 30_000);

	it('reads a relative --pins from the current folder when nothing set INIT_CWD', async () => {
		const file = writePins(pinsOf());
		const ran = await node([...SCRIPT, '--fetch-only', '--pins', relative(root, file)], 20_000, {
			INIT_CWD: undefined
		});
		expect(ran.code, ran.all).toBe(0);
		expect(ran.lines[0]).toBe(
			`Every pinned archive in ${file}, downloaded from its host and checked:`
		);
		expect(ran.all).toMatch(/8 pinned archives: 8 matched\./);
		expect(fenced).toEqual([]);
	}, 30_000);

	it('reads ops/release/versions.json without --pins, and asks only its hosts, through the fence', async () => {
		// The fence first, in this same case: a child with the same environment
		// asks a name that never resolves, and the proxy must be the one asked.
		// If it is not, this throws and the script is never run.
		const proof = await node([
			'-e',
			"fetch('https://pins.invalid/').then(() => console.log('answered'), (e) => console.log('refused', e.message))"
		]);
		expect(proof.all).toContain('refused');
		expect(fenced).toEqual(['pins.invalid:443']);
		fenced.length = 0;

		const committed = JSON.parse(
			readFileSync(join(root, 'ops/release/versions.json'), 'utf8')
		) as Record<string, Record<string, { url: string }>>;
		const urls = COMPONENTS.flatMap((c) => PLATFORMS.map((p) => committed[c][p].url));
		const ran = await release('--fetch-only');
		expect(ran.code, ran.all).toBe(1);
		for (const url of urls) {
			const line = ran.lines.find((l) => l.includes(url)) ?? '';
			expect(line, `${url}\n${ran.all}`).toMatch(/^\s+FAILED\b/);
			// The proxy's own refusal, from under fetch's 'fetch failed'.
			expect(line).toContain('502');
		}
		expect(ran.all).toMatch(/8 pinned archives: 0 matched, 8 FAILED/);
		expect(new Set(fenced)).toEqual(new Set(urls.map((u) => `${new URL(u).hostname}:443`)));
		expect(asked()).toEqual({});
		expect(standIns()).toBe('');
		expect(leftUnder(releaseDir)).toEqual([]);
	}, 30_000);
});
