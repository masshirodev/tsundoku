import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The servers a run starts outside Playwright's own webServer, recorded in the
 * run's directory so the next run can stop them when this one was killed.
 * No side effects: `run-dir.ts` calls `sweepRuns` as the config loads,
 * `run-servers.spec.ts` calls it on a folder of its own, and
 * `tests/highlights-preview.ts` imports `recordServer` without touching the
 * run's folder or `TMPDIR`.
 *
 * A runner killed outright (an agent's session ending, a `kill -9`) runs no
 * global teardown, so a server a global setup started is reparented and goes
 * on serving, as the friend world's `scripts/serve.ts` did. Its port comes from
 * the OS, so the next run takes a new one and its "port is taken" check never
 * meets the old server; that run's sweep would then remove the dead run's
 * directory, home included, under a server that still holds its database open
 * (deleted files that, on a default `TMPDIR`, stay in RAM). A world an e2e
 * file starts for itself is a worker's child, and the worker outlives a runner
 * killed alone long enough to run its `afterAll`; a worker killed too (the OOM
 * killer) leaves that world serving the same way, its folder inside the run's.
 *
 * So every such server is recorded: the browse and friend setups' own, and
 * every world's preview through `startPreview`, each before it waits for an
 * answer. A record is one file per process (`servers/<name>-<pid>.json`), so
 * two workers' worlds of one name never overwrite each other's, and holds the
 * pid and the process's start time (`/proc/<pid>/stat`, field 22: a pid alone
 * may name a newer process once the old one is gone), the port, and for a
 * world the words the sweep names it by. The sweep, before it removes a dead
 * run's directory, stops each recorded server that is still that same process
 * (SIGTERM, then SIGKILL). A live run's directory is never opened: its runner
 * is alive, and its servers are its own. Nothing is stopped by name or
 * pattern, only by the recorded pid, and only when the start time matches; a
 * record it cannot check (no `/proc`) is named in the log and left running.
 *
 * The runner is known the same way. Its directory is named after its pid,
 * and a pid is reused: a killed run's pid, taken since by some other process
 * (a shell, an editor), would read as a live runner and its servers would
 * never be stopped. So the run writes `runner.json`, its pid and start time,
 * and the sweep counts the runner alive only while that pid is still the
 * process that started then.
 */

export const RUN_PREFIX = 'tsundoku-e2e-run-';
const SERVERS = 'servers';
const RUNNER = 'runner.json';

/** `what`, when set, is how the sweep names the server ('the offline-hide world’s preview'). */
export type ServerRecord = {
	name: string;
	pid: number;
	started?: string;
	port?: number;
	what?: string;
};

export function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (e) {
		// A pid this user may not signal is still a live process.
		return (e as NodeJS.ErrnoException).code === 'EPERM';
	}
}

/** When the process started, in clock ticks since boot, or undefined (no such process, no `/proc`). */
export function startedAt(pid: number): string | undefined {
	try {
		const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
		// The command name, field 2, is in parentheses and may hold spaces.
		return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
	} catch {
		return undefined;
	}
}

/** Still the process the record was written for: alive, and started when it was. */
function same(record: ServerRecord): boolean {
	if (!alive(record.pid)) return false;
	const now = startedAt(record.pid);
	// A zombie's stat is still there; it has exited all the same.
	return now !== undefined && now === record.started && !zombie(record.pid);
}

function zombie(pid: number): boolean {
	try {
		const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
		return stat.slice(stat.lastIndexOf(')') + 2).startsWith('Z');
	} catch {
		return false;
	}
}

/**
 * Records a server this run started, in its directory, for a later sweep:
 * a file of its own per process, so a second server of the same name (a
 * second worker's world) is a second record, never a replacement.
 */
export function recordServer(
	runDir: string,
	name: string,
	pid: number,
	port?: number,
	what?: string
) {
	mkdirSync(join(runDir, SERVERS), { recursive: true });
	const record: ServerRecord = { name, pid, started: startedAt(pid), port, what };
	writeFileSync(join(runDir, SERVERS, `${name}-${pid}.json`), JSON.stringify(record));
}

/** Records the runner of the run whose directory this is, for the next run's sweep. */
export function recordRunner(runDir: string, pid: number) {
	writeFileSync(join(runDir, RUNNER), JSON.stringify({ pid, started: startedAt(pid) }));
}

/**
 * Whether the run that made `runDir` is still going. With its `runner.json`,
 * only while its pid is still the process that started when it was written.
 * A directory without one (a run from before the record, or one killed
 * before it wrote it), or with one it cannot read, keeps the pid-only rule:
 * a live pid is a live runner, so a run that is going is never swept, at the
 * cost of a dead one whose pid was taken being left until that pid is free.
 */
function runnerAlive(runDir: string, pid: number): boolean {
	if (!alive(pid)) return false;
	let started: unknown;
	try {
		started = JSON.parse(readFileSync(join(runDir, RUNNER), 'utf8'))?.started;
	} catch {
		return true;
	}
	if (typeof started !== 'string') return true;
	return startedAt(pid) === started && !zombie(pid);
}

function records(runDir: string): ServerRecord[] {
	let names: string[];
	try {
		names = readdirSync(join(runDir, SERVERS));
	} catch {
		return [];
	}
	const found: ServerRecord[] = [];
	for (const name of names) {
		try {
			const record = JSON.parse(readFileSync(join(runDir, SERVERS, name), 'utf8'));
			if (Number.isInteger(record?.pid) && record.pid > 0) found.push(record);
		} catch {
			// Half written by the run that was killed: nothing to stop by.
		}
	}
	return found;
}

const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** SIGTERM, then SIGKILL once `graceMs` has passed. True once it has gone. */
function stop(pid: number, graceMs: number, record: ServerRecord): boolean {
	const signal = (sig: NodeJS.Signals) => {
		try {
			process.kill(pid, sig);
		} catch {
			// Gone already.
		}
	};
	signal('SIGTERM');
	for (const end = Date.now() + graceMs; Date.now() < end; pause(50))
		if (!same(record)) return true;
	signal('SIGKILL');
	for (const end = Date.now() + 2_000; Date.now() < end; pause(50)) if (!same(record)) return true;
	return false;
}

/**
 * Removes every run directory under `base` whose runner is gone, first
 * stopping each server it recorded that is still the same process. A
 * directory whose runner is alive is left whole. Returns what it said.
 */
export function sweepRuns(
	base: string,
	{
		graceMs = 5_000,
		log = (line: string): void => void process.stderr.write(`[run-dir] ${line}\n`)
	}: { graceMs?: number; log?: (line: string) => void } = {}
): string[] {
	const said: string[] = [];
	const say = (line: string) => {
		said.push(line);
		log(line);
	};
	let names: string[];
	try {
		names = readdirSync(base);
	} catch {
		return said;
	}
	for (const name of names) {
		const runner = Number(name.slice(RUN_PREFIX.length));
		if (!name.startsWith(RUN_PREFIX) || !Number.isInteger(runner) || runner <= 0) continue;
		const dir = join(base, name);
		if (runnerAlive(dir, runner)) continue;
		for (const record of records(dir)) {
			const named = typeof record.what === 'string' ? record.what : `the ${record.name} server`;
			const what = `${named} (pid ${record.pid}${record.port ? `, port ${record.port}` : ''}) left by run ${runner}, whose runner is gone`;
			if (record.started === undefined) {
				if (alive(record.pid))
					say(
						`not stopping ${what}: its start time was not recorded, so pid ${record.pid} may be another process now`
					);
				continue;
			}
			if (!same(record)) continue;
			say(stop(record.pid, graceMs, record) ? `stopped ${what}` : `could not stop ${what}`);
		}
		// A run that was killed, or a `--list`, which has no teardown.
		rmSync(dir, { recursive: true, force: true });
	}
	return said;
}
