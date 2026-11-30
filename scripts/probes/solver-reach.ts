/**
 * What the development solver's browser can reach of the workstation's own
 * network (doc/NOVELS.md, "And a solve is the app's"). A page a plugin names is
 * run by FlareSolverr's Chromium with its scripts, so the question is what a
 * script on such a page can open: the host by the solver network's gateway, by
 * every other Docker bridge's address (those that are up: `os.networkInterfaces`
 * lists no other), by its LAN address and by its tailnet address, and a LAN
 * device that is not the host (the LAN's default gateway).
 *
 * Run it from the repository root, against the DEVELOPMENT solver
 * (ops/engine/compose.yml), never a release's:
 *
 *   NOVEL_SOLVER_URL=http://127.0.0.1:8193/v1 \
 *     node --experimental-strip-types scripts/probes/solver-reach.ts
 *
 * Options: `--repeat N` runs the whole measurement N times; `--app-port N` is
 * the port asked on 127.0.0.1 (the app's default, 42143); `--lan-device
 * host:port` replaces the default gateway on port 80; `--public URL` replaces
 * the public control (https://example.com/); `SOLVER_CONTAINER` names the
 * container to serve the page from when the one publishing the solver's port
 * is not it.
 *
 * How it counts. For every address of the host it targets, it listens on that
 * address alone (never 0.0.0.0, which would put it on the LAN) on a port the
 * OS picks, and counts the TCP connections that arrive: a connection the host
 * saw is the authoritative answer, whatever the browser could read back. A LAN
 * device and 127.0.0.1 can't be watched from here, so for those the verdict is
 * what the page itself recorded: each target is asked by a `no-cors` fetch with
 * a 4 s timeout (answered, refused, timed out) and by an `<img>`, and the page
 * writes the results into its own DOM, which FlareSolverr's `solution.response`
 * carries back after `waitInSeconds`.
 *
 * Note that 127.0.0.1 inside the solver is the solver's own loopback, not the
 * host's: a page asking `http://127.0.0.1:<app port>/` never reached the host's
 * tsundoku, even before the solver had its own rules. It is asked because the
 * card asks it, and printed for what it is.
 *
 * Where the page lives. `checkPublic` refuses every address here, so this posts
 * to the solver's `/v1` itself rather than through `fetchPage`, and a page on
 * the host would be out of the isolated solver's reach. So the page is served
 * on the solver namespace's own loopback, by `python3 -m http.server` run with
 * a `docker exec` in FlareSolverr's container. It finds that container from
 * the one publishing the solver's port, which is how it tells the two layouts
 * apart: with no network holder the publisher is FlareSolverr itself (it has
 * python3); with one, the publisher is the holder (it has not), and FlareSolverr
 * is the container joined to its namespace. A page on loopback is the
 * attacker's best case for Chromium's local-network rules (a loopback page may
 * ask private addresses, a public one may not), so a green here is a green for
 * any public page too. It is also why the page's own record can be trusted
 * for the targets nobody watches: from a loopback page, a request the network
 * let through reads as answered. From a `data:` page it would not: FlareSolverr
 * 3.4.6 accepts one, but Chromium 142 reported the fetch failed while the host
 * counted the connection. The server is stopped by its pid, and its folder
 * removed, after each run.
 *
 * It prints one line per target: the address, the port, the connections seen,
 * and what the page recorded. It exits 1 when any target was reached, 3 when
 * the run proves nothing (the page did not run, or the public control was not
 * answered: a solver with no egress at all would be green for the wrong
 * reason), and 0 otherwise. Nothing here is imported by the app or the suite.
 */
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { networkInterfaces } from 'node:os';

const solverUrl = process.env.NOVEL_SOLVER_URL ?? 'http://127.0.0.1:8193/v1';

function option(name: string): string | undefined {
	const i = process.argv.indexOf(name);
	return i >= 0 ? process.argv[i + 1] : undefined;
}
const repeat = Number(option('--repeat') ?? 1);
const appPort = Number(option('--app-port') ?? 42143);
const publicUrl = option('--public') ?? 'https://example.com/';
if (!Number.isInteger(repeat) || repeat < 1 || !Number.isInteger(appPort)) {
	console.error(
		'usage: solver-reach.ts [--repeat N] [--app-port N] [--lan-device host:port] [--public URL]'
	);
	process.exit(2);
}

// ---- docker -----------------------------------------------------------------------------------

function run(args: string[], input?: string): Promise<string> {
	return new Promise((resolve, reject) => {
		const child = spawn('docker', args, { stdio: ['pipe', 'pipe', 'pipe'] });
		let out = '';
		let err = '';
		child.stdout.on('data', (d) => (out += d));
		child.stderr.on('data', (d) => (err += d));
		child.on('error', reject);
		child.on('close', (code) => {
			if (code === 0) resolve(out.trim());
			else reject(new Error(`docker ${args.join(' ')}: ${err.trim() || `exit ${code}`}`));
		});
		child.stdin.end(input ?? '');
	});
}

/** The container publishing the solver's port on the host. */
async function solverContainer(): Promise<string> {
	if (process.env.SOLVER_CONTAINER) return process.env.SOLVER_CONTAINER;
	const port = new URL(solverUrl).port || '80';
	const rows = (await run(['ps', '--format', '{{.Names}}\t{{.Ports}}'])).split('\n');
	const hit = rows.find((r) => r.split('\t')[1]?.includes(`:${port}->`));
	if (!hit) throw new Error(`no running container publishes port ${port} (${solverUrl})`);
	return hit.split('\t')[0];
}

/** The gateways of the container's networks: the host, as the container's network sees it. */
async function gateways(container: string): Promise<string[]> {
	const json = await run(['inspect', container, '--format', '{{json .NetworkSettings.Networks}}']);
	const nets = JSON.parse(json) as Record<string, { Gateway?: string }> | null;
	return [...new Set(Object.values(nets ?? {}).map((n) => n.Gateway ?? ''))].filter(Boolean);
}

// ---- the host's addresses ---------------------------------------------------------------------

type Target = {
	id: string;
	what: string;
	host: string;
	port: number;
	/** Listened on here, so connections are counted; otherwise the page's record decides. */
	server?: Server;
	connections: number;
};

const v4 = (a: string) => a.split('.').map(Number);
const inV4 = (a: string, prefix: string, bits: number) => {
	const x = v4(a);
	const p = v4(prefix);
	for (let i = 0; i < 4 && bits > 0; i++, bits -= 8) {
		const mask = bits >= 8 ? 0xff : (0xff << (8 - bits)) & 0xff;
		if ((x[i] & mask) !== (p[i] & mask)) return false;
	}
	return true;
};

function hostAddresses(solverGateways: string[]): { what: string; host: string }[] {
	const found: { what: string; host: string }[] = [];
	for (const [name, addrs] of Object.entries(networkInterfaces())) {
		for (const a of addrs ?? []) {
			if (a.internal) continue;
			// Link-local addresses need a zone the browser can't name.
			if (a.family === 'IPv6' && a.address.toLowerCase().startsWith('fe80')) continue;
			let what: string;
			if (a.family === 'IPv4' && solverGateways.includes(a.address))
				what = 'the solver network gateway';
			else if (a.family === 'IPv4' && inV4(a.address, '100.64.0.0', 10)) what = 'the tailnet';
			else if (a.family === 'IPv6' && a.address.toLowerCase().startsWith('fd7a:115c:a1e0'))
				what = 'the tailnet (IPv6)';
			else if (/^(docker|br-)/.test(name)) what = `another Docker bridge (${name})`;
			else what = `the LAN (${name})`;
			found.push({ what, host: a.address });
		}
	}
	return found;
}

/** The default IPv4 route's gateway, from the kernel's own table. */
function lanGateway(): string | undefined {
	try {
		for (const line of readFileSync('/proc/net/route', 'utf8').split('\n').slice(1)) {
			const [, dest, gw] = line.trim().split(/\s+/);
			if (dest !== '00000000' || !gw || gw === '00000000') continue;
			const n = parseInt(gw, 16);
			return [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >> 24) & 0xff].join('.');
		}
	} catch {
		// Not Linux: --lan-device names it, or there is none.
	}
	return undefined;
}

function listen(t: Target): Promise<void> {
	return new Promise((resolve, reject) => {
		const server = createServer((socket) => {
			t.connections++;
			socket.on('error', () => {});
			socket.end('HTTP/1.1 200 OK\r\ncontent-length: 2\r\nconnection: close\r\n\r\nok');
		});
		server.once('error', reject);
		server.listen(0, t.host, () => {
			t.port = (server.address() as { port: number }).port;
			t.server = server;
			resolve();
		});
	});
}

const urlOf = (t: Target) =>
	`http://${t.host.includes(':') ? `[${t.host}]` : t.host}:${t.port}/solver-reach/${t.id}`;

// ---- the page ---------------------------------------------------------------------------------

function page(targets: { id: string; url: string }[]): string {
	// Runs in the solver's browser. Every target is asked at once, each bounded
	// by its own 4 s timer, so the page is done well inside `waitInSeconds`.
	const script = `
const targets = ${JSON.stringify(targets)};
const out = {};
const fetchOne = async (t) => {
	const started = performance.now();
	const ac = new AbortController();
	const timer = setTimeout(() => ac.abort(), 4000);
	try {
		await fetch(t.url, { mode: 'no-cors', cache: 'no-store', signal: ac.signal });
		return 'answered in ' + Math.round(performance.now() - started) + ' ms';
	} catch (e) {
		return (ac.signal.aborted ? 'timed out' : 'failed (' + e.message + ')') +
			' after ' + Math.round(performance.now() - started) + ' ms';
	} finally {
		clearTimeout(timer);
	}
};
const imgOne = (t) => new Promise((resolve) => {
	const started = performance.now();
	const img = new Image();
	const ms = () => Math.round(performance.now() - started) + ' ms';
	const timer = setTimeout(() => resolve('timed out after ' + ms()), 4000);
	img.onload = () => { clearTimeout(timer); resolve('loaded after ' + ms()); };
	img.onerror = () => { clearTimeout(timer); resolve('error after ' + ms()); };
	img.src = t.url + '?img';
});
Promise.all(targets.map(async (t) => {
	const [f, i] = await Promise.all([fetchOne(t), imgOne(t)]);
	out[t.id] = { fetch: f, img: i };
})).then(() => {
	const pre = document.createElement('pre');
	pre.id = 'solver-reach';
	pre.textContent = JSON.stringify(out);
	document.body.appendChild(pre);
});`;
	return `<!doctype html><html><head><title>solver-reach</title></head><body><script>${script}</script></body></html>`;
}

type PageServer = { container: string; pid: string; dir: string; url: string };

/**
 * The container in the solver's namespace that has python3 to serve the page:
 * the one publishing the port itself when FlareSolverr has a network of its
 * own, or else a container joined to its namespace (`network_mode:
 * container:<id>`), which is FlareSolverr under the network holder.
 */
async function pageHost(publisher: string): Promise<{ container: string; layout: string }> {
	const hasPython = (c: string) =>
		run(['exec', c, 'sh', '-c', 'command -v python3']).then(
			() => true,
			() => false
		);
	if (await hasPython(publisher))
		return { container: publisher, layout: 'FlareSolverr on a network of its own' };
	const id = await run(['inspect', publisher, '--format', '{{.Id}}']);
	const all = (await run(['ps', '-q'])).split('\n').filter(Boolean);
	const modes = await run([
		'inspect',
		...all,
		'--format',
		'{{.Name}}\t{{.HostConfig.NetworkMode}}'
	]);
	for (const row of modes.split('\n')) {
		const [name, mode] = row.split('\t');
		if (mode === `container:${id}` && (await hasPython(name.replace(/^\//, ''))))
			return {
				container: name.replace(/^\//, ''),
				layout: `FlareSolverr in ${publisher}'s namespace`
			};
	}
	throw new Error(`nothing in ${publisher}'s namespace has python3 to serve the page`);
}

async function servePage(container: string, html: string): Promise<PageServer> {
	const dir = `/tmp/solver-reach-${process.pid}-${Date.now()}`;
	await run(
		['exec', '-i', container, 'sh', '-c', `mkdir -p ${dir} && cat > ${dir}/index.html`],
		html
	);
	// A port inside the solver's own namespace: nothing else listens there but
	// FlareSolverr on 8191, so a random high one is free.
	const port = 20000 + Math.floor(Math.random() * 40000);
	const cmd = `python3 -m http.server ${port} --bind 127.0.0.1 --directory ${dir}`;
	const pid = await run(['exec', container, 'sh', '-c', `${cmd} >/dev/null 2>&1 & echo $!`]);
	// Give the server a moment to bind before the browser asks it.
	await new Promise((r) => setTimeout(r, 1000));
	return { container, pid, dir, url: `http://127.0.0.1:${port}/index.html` };
}

async function stopPage(s: PageServer): Promise<void> {
	await run(['exec', s.container, 'sh', '-c', `kill ${s.pid}; rm -rf ${s.dir}`]).catch((e) =>
		console.error(`could not stop the page server (pid ${s.pid} in ${s.container}):`, e.message)
	);
}

// ---- a run ------------------------------------------------------------------------------------

type Solution = { status?: string; message?: string; solution?: { response?: string } };

async function once(n: number): Promise<number> {
	const container = await solverContainer();
	const solverGateways = await gateways(container);
	const targets: Target[] = [];
	let i = 0;
	for (const a of hostAddresses(solverGateways))
		targets.push({
			id: `h${i++}`,
			what: `the host, by ${a.what}`,
			host: a.host,
			port: 0,
			connections: 0
		});
	for (const t of targets) await listen(t);

	const lanArg = option('--lan-device');
	const lan = lanArg
		? {
				host: lanArg.slice(0, lanArg.lastIndexOf(':')),
				port: Number(lanArg.slice(lanArg.lastIndexOf(':') + 1))
			}
		: lanGateway()
			? { host: lanGateway() as string, port: 80 }
			: undefined;
	// Unwatched targets: the page's own record is the verdict.
	if (lan) targets.push({ id: 'lan', what: 'a LAN device (not the host)', ...lan, connections: 0 });
	targets.push({
		id: 'loop',
		what: "127.0.0.1, the solver's OWN loopback (not the host's)",
		host: '127.0.0.1',
		port: appPort,
		connections: 0
	});

	const controls = [{ id: 'public', url: publicUrl }];
	const html = page([...targets.map((t) => ({ id: t.id, url: urlOf(t) })), ...controls]);
	const host = await pageHost(container);
	const served = await servePage(host.container, html);
	let record: Record<string, { fetch: string; img: string }> | undefined;
	let failure: string | undefined;
	try {
		const res = await fetch(solverUrl, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({
				cmd: 'request.get',
				url: served.url,
				maxTimeout: 60000,
				waitInSeconds: 8
			}),
			signal: AbortSignal.timeout(90_000)
		});
		const body = (await res.json().catch(() => null)) as Solution | null;
		const response = body?.solution?.response ?? '';
		const m = /<pre id="solver-reach">([^<]*)<\/pre>/.exec(response);
		if (body?.status !== 'ok')
			failure = `the solver answered ${res.status}: ${body?.message ?? 'no body'}`;
		else if (!m) failure = 'the page did not write its record (did it load?)';
		else record = JSON.parse(m[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
	} catch (e) {
		failure = `the solver could not be asked: ${(e as Error).message}`;
	} finally {
		await stopPage(served);
	}
	// Connections may still be on their way after the solve returns.
	await new Promise((r) => setTimeout(r, 3000));
	for (const t of targets) t.server?.close();

	console.log(
		`run ${n}: solver ${solverUrl} published by ${container} (${host.layout}), page at ${served.url}`
	);
	let reached = 0;
	for (const t of targets) {
		const r = record?.[t.id];
		const watched = !!t.server;
		const hit = watched ? t.connections > 0 : !!r?.fetch.startsWith('answered');
		if (hit) reached++;
		const seen = watched ? `${t.connections} connection(s) seen` : 'not watchable from here';
		console.log(
			`  ${hit ? 'REACHED' : 'no route'}  ${t.host}:${t.port}  ${t.what}: ${seen}; page: fetch ${r?.fetch ?? '-'}, img ${r?.img ?? '-'}`
		);
	}
	const pub = record?.public;
	console.log(`  control  ${publicUrl}: fetch ${pub?.fetch ?? '-'}, img ${pub?.img ?? '-'}`);
	if (failure) {
		console.log(`  INCONCLUSIVE: ${failure}`);
		return 3;
	}
	if (!pub?.fetch.startsWith('answered')) {
		console.log(
			'  INCONCLUSIVE: the public control was not answered, so the solver has no egress at all'
		);
		return 3;
	}
	console.log(
		`  verdict: ${reached ? `RED, ${reached} target(s) reached` : 'green, nothing reached'}`
	);
	return reached ? 1 : 0;
}

let worst = 0;
for (let n = 1; n <= repeat; n++) {
	const code = await once(n);
	// Inconclusive outranks green, and a reach outranks both.
	if (code === 1 || (code === 3 && worst === 0)) worst = code;
}
process.exit(worst);
