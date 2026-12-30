import { spawn, type ChildProcess } from 'node:child_process';
import { recordServer } from './helpers/run-servers';

/**
 * How an e2e file starts, records and stops a preview of the build for a world
 * of its own: `startPreview(() => (server = spawnPreview(port, env)), base,
 * 'the … preview')` in the hook, `await stopPreview(server)` in `afterAll`
 * before the world's folder goes (doc/TESTING.md, "Temporary folders").
 */

/**
 * A preview of the build on `port`, spawned as node itself
 * (`node node_modules/vite/bin/vite.js preview`), never through `npx`: npx is
 * npm, which runs vite as a child of its own, so its pid is not the server's,
 * and the record `startPreview` writes would name npm. npm forwards a SIGTERM
 * to vite, but nothing can forward the SIGKILL the next run's sweep sends
 * when a server outlasts its grace, nor a kill of npm by anyone else: vite
 * would serve on, reparented. `vite preview` reads `vite.config.ts` from the
 * cwd either way, so the path is the cwd's, as browse-setup's is.
 *
 * `env` is the world's whole environment, as the spawn it replaces had it;
 * `args` are passed after `--strictPort` (a `--host`).
 */
export function spawnPreview(
	port: number | string,
	env: NodeJS.ProcessEnv,
	args: string[] = []
): ChildProcess {
	return spawn(
		process.execPath,
		['node_modules/vite/bin/vite.js', 'preview', '--port', String(port), '--strictPort', ...args],
		{ env, stdio: 'ignore' }
	);
}

/**
 * Starts a preview and waits for it, and only it, to answer on `base`.
 *
 * The e2e files that start a world of their own serve the build on a port
 * the OS gave them, or on one the gate pinned, and `vite preview --strictPort`
 * exits when that port is taken after all. A poll that only asks "does
 * something answer on the port?" would then run the file's cases against
 * whichever server holds it, with another file's database (the collision the
 * frame had while it borrowed `PLAYWRIGHT_WORKS_PORT`). So:
 *
 * - before `start` runs, nothing may answer on `base` yet: an answer then is
 *   someone else's server, and the file stops there;
 * - the child `start` returns must be node itself (`spawnPreview`); anything
 *   else is stopped and refused, since its pid is not the server's;
 * - the child is recorded in the run's folder before the first poll, so a run
 *   killed while the world starts leaves it named for the next run's sweep;
 * - after it, the poll fails the moment its own child has exited, checked
 *   before and after every probe, so a lost port is a clear error.
 *
 * The record (`recordServer`, `tests/helpers/run-servers.ts`): one file per
 * process, so two workers' worlds of one name never overwrite each other's,
 * with the child's pid, its start time, the port and `what`, which is how the
 * sweep names it. It is written whenever a run folder is known: `runDir`,
 * else `PLAYWRIGHT_RUN_DIR`, which `tests/helpers/run-dir.ts` sets for every
 * e2e run. A unit spec has neither, and nothing is written.
 *
 * Why it matters only for some kills: a runner killed alone leaves its worker
 * alive, and the worker runs every `afterAll` before it exits, which stops the
 * world. The record is for a worker killed too (the OOM killer, a kill of the
 * run's process tree) and for a runner killed while the hook still waits here,
 * when the file's own variable may not be set yet. Hence `start` assigns the
 * file's variable itself, so `afterAll` reaches the child even mid-poll.
 *
 * What it cannot see: a server that takes the port in the instant between
 * the OS handing it out and `start`, and answers before our child has had
 * time to exit. Identifying the answering process would close that; the
 * OS's ephemeral port makes the window small enough not to be worth it here.
 */
export async function startPreview(
	start: () => ChildProcess,
	base: string,
	what: string,
	{
		tries = 120,
		waitMs = 500,
		runDir = process.env.PLAYWRIGHT_RUN_DIR
	}: { tries?: number; waitMs?: number; runDir?: string } = {}
): Promise<ChildProcess> {
	if (await answers(base)) {
		throw new Error(`${what}: something else already answers on ${base}`);
	}
	const child = start();
	if (child.spawnfile !== process.execPath) {
		await stopPreview(child);
		throw new Error(
			`${what}: started ${child.spawnfile}, not node itself, so its pid is not the server's: start it with spawnPreview`
		);
	}
	// Before the first poll, as browse-setup records its server: a runner
	// killed while this waits leaves the world named. No pid: the spawn
	// failed, and the exit check below says so.
	if (runDir && child.pid)
		recordServer(runDir, 'preview', child.pid, Number(new URL(base).port) || undefined, what);
	const exited = () =>
		child.exitCode !== null || child.signalCode !== null
			? new Error(
					`${what} exited (${child.exitCode ?? child.signalCode}) before it answered on ${base}: its port was taken, or the build is missing`
				)
			: null;
	for (let i = 0; i < tries; i++) {
		const early = exited();
		if (early) throw early;
		const answered = await answers(base);
		// An answer only counts while our own child is still alive.
		const late = exited();
		if (late) throw late;
		if (answered) return child;
		await new Promise((r) => setTimeout(r, waitMs));
	}
	child.kill();
	throw new Error(`${what} never answered on ${base}`);
}

/**
 * Stops a preview and resolves once it has exited, and so once its port is
 * free (the kernel closes a dead process's listening socket): SIGTERM, which
 * vite answers by closing its server and exiting, then SIGKILL after
 * `graceMs`. Awaited in `afterAll` before the world's folder is removed, so
 * the database never goes under a server still closing, and before the next
 * file on a pinned port starts its own (the works frames share one, one after
 * another): `startPreview` refuses a port that still answers. A child that
 * never started, or has exited already, resolves at once.
 */
export async function stopPreview(
	child: ChildProcess | null | undefined,
	{ graceMs = 5_000 } = {}
): Promise<void> {
	if (!child || !child.pid) return;
	const done = () => child.exitCode !== null || child.signalCode !== null;
	if (done()) return;
	const exit = new Promise<void>((r) => child.once('exit', () => r()));
	const within = async (ms: number) => {
		let timer: NodeJS.Timeout | undefined;
		const late = new Promise<false>((r) => (timer = setTimeout(r, ms, false)));
		try {
			return await Promise.race([exit.then(() => true as const), late]);
		} finally {
			clearTimeout(timer);
		}
	};
	child.kill('SIGTERM');
	if (await within(graceMs)) return;
	child.kill('SIGKILL');
	await within(5_000);
}

async function answers(base: string): Promise<boolean> {
	try {
		return (await fetch(`${base}/`, { redirect: 'manual' })).status > 0;
	} catch {
		return false;
	}
}
