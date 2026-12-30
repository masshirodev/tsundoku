import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { spawnPreview, startPreview, stopPreview } from './highlights-preview';
import * as runServers from './helpers/run-servers';
import { startedAt } from './helpers/run-servers';

/**
 * The e2e worlds' preview: a port someone else serves is an error, never a
 * run against their server and database; a child that is not node itself is
 * refused, since its pid is not the server's; the child is recorded in the
 * run's folder before the wait, and nowhere without one; and its stop waits
 * for it to exit. The run folder here is a folder of this file's own.
 */
let other: Server | null = null;

const children: ChildProcess[] = [];
const folders: string[] = [];

afterEach(async () => {
	await new Promise<void>((r) => (other ? other.close(() => r()) : r()));
	other = null;
	for (const child of children.splice(0)) {
		try {
			process.kill(child.pid!, 'SIGKILL');
		} catch {
			// Gone already.
		}
	}
	for (const dir of folders.splice(0)) rmSync(dir, { recursive: true, force: true });
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
});

function runFolder() {
	const dir = mkdtempSync(join(tmpdir(), 'highlights-preview-'));
	folders.push(dir);
	return dir;
}

/** A child that answers on `base`'s port, as a preview does. */
function answering(base: string) {
	const child = spawn(process.execPath, [
		'-e',
		`require('node:http').createServer((q, s) => s.end('ok')).listen(${new URL(base).port}, '127.0.0.1')`
	]);
	children.push(child);
	return child;
}

const exited = (child: ChildProcess) =>
	child.exitCode !== null || child.signalCode !== null
		? Promise.resolve()
		: new Promise((r) => child.once('exit', r));

/** A server that is not ours, holding a port, as the works frames would. */
async function someoneElse(): Promise<string> {
	other = createServer((_req, res) => res.end('not yours'));
	await new Promise<void>((r) => other!.listen(0, '127.0.0.1', () => r()));
	return `http://127.0.0.1:${(other.address() as AddressInfo).port}`;
}

/** A free port nobody serves. */
async function freeBase(): Promise<string> {
	const probe = createServer();
	await new Promise<void>((r) => probe.listen(0, '127.0.0.1', () => r()));
	const { port } = probe.address() as AddressInfo;
	await new Promise<void>((r) => probe.close(() => r()));
	return `http://127.0.0.1:${port}`;
}

describe('startPreview', () => {
	it('refuses a port another server already answers on, before it starts anything', async () => {
		const base = await someoneElse();
		let started = false;
		await expect(
			startPreview(
				() => {
					started = true;
					return spawn(process.execPath, ['-e', 'setTimeout(() => {}, 5000)']);
				},
				base,
				'the frame',
				{ tries: 3, waitMs: 20 }
			)
		).rejects.toThrow(/something else already answers/);
		expect(started).toBe(false);
	});

	it('fails as soon as its own child exits, instead of polling the port to the end', async () => {
		const base = await freeBase();
		const began = Date.now();
		await expect(
			startPreview(() => spawn(process.execPath, ['-e', 'process.exit(1)']), base, 'the frame', {
				tries: 400,
				waitMs: 50
			})
		).rejects.toThrow(/exited \(1\) before it answered/);
		// 400 tries of 50 ms is 20 s; the exit is seen within the first few.
		expect(Date.now() - began).toBeLessThan(5_000);
	});

	it('returns its child once that child answers', async () => {
		const base = await freeBase();
		const port = new URL(base).port;
		const child = await startPreview(
			() =>
				spawn(process.execPath, [
					'-e',
					`require('node:http').createServer((q, s) => s.end('ok')).listen(${port}, '127.0.0.1')`
				]),
			base,
			'the frame',
			{ tries: 100, waitMs: 50 }
		);
		expect(child.exitCode).toBeNull();
		child.kill();
	});

	it('gives up, and stops its child, when nothing ever answers', async () => {
		const base = await freeBase();
		const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 5000)']);
		await expect(
			startPreview(() => child, base, 'the frame', { tries: 3, waitMs: 20 })
		).rejects.toThrow(/never answered/);
		await new Promise((r) => child.once('exit', r));
		expect(child.signalCode).toBe('SIGTERM');
	});

	it('refuses a child that is not node itself: it stops it and records nothing', async () => {
		const base = await freeBase();
		const dir = runFolder();
		let child: ChildProcess | undefined;
		await expect(
			startPreview(
				() => {
					child = spawn('sh', ['-c', 'sleep 5']);
					children.push(child);
					return child;
				},
				base,
				'the frame',
				{ tries: 3, waitMs: 20, runDir: dir }
			)
		).rejects.toThrow(
			"the frame: started sh, not node itself, so its pid is not the server's: start it with spawnPreview"
		);
		expect(child!.exitCode !== null || child!.signalCode !== null).toBe(true);
		expect(readdirSync(dir)).toEqual([]);
	});

	it('records its child in the run folder before the wait: pid, start time, port and its words', async () => {
		const base = await freeBase();
		const dir = runFolder();
		const port = Number(new URL(base).port);
		let seen: unknown[] = [];
		const child = await startPreview(
			() => {
				const c = answering(base);
				// The poll has not run yet when start returns; the record is read
				// at the first probe, before the child has had time to listen.
				queueMicrotask(() => {
					seen = existsSync(join(dir, 'servers')) ? readdirSync(join(dir, 'servers')) : [];
				});
				return c;
			},
			base,
			'the frame',
			{ tries: 100, waitMs: 50, runDir: dir }
		);
		expect(seen).toEqual([`preview-${child.pid}.json`]);
		expect(
			JSON.parse(readFileSync(join(dir, 'servers', `preview-${child.pid}.json`), 'utf8'))
		).toEqual({
			name: 'preview',
			pid: child.pid,
			started: startedAt(child.pid!),
			port,
			what: 'the frame'
		});
	});

	it('writes nothing without a run folder', async () => {
		vi.stubEnv('PLAYWRIGHT_RUN_DIR', undefined);
		const record = vi.spyOn(runServers, 'recordServer');
		const base = await freeBase();
		const child = await startPreview(() => answering(base), base, 'the frame', {
			tries: 100,
			waitMs: 50
		});
		expect(child.exitCode).toBeNull();
		// Nothing recorded anywhere: not in the cwd, not under tmpdir(), not in a
		// folder of its own choosing.
		expect(record).not.toHaveBeenCalled();
	});

	it('takes its run folder from PLAYWRIGHT_RUN_DIR when none is passed', async () => {
		const dir = runFolder();
		vi.stubEnv('PLAYWRIGHT_RUN_DIR', dir);
		const base = await freeBase();
		const child = await startPreview(() => answering(base), base, 'the frame', {
			tries: 100,
			waitMs: 50
		});
		expect(readdirSync(join(dir, 'servers'))).toEqual([`preview-${child.pid}.json`]);
	});
});

describe('spawnPreview', () => {
	it('spawns vite’s preview as node itself, on the port, with the environment it is given', async () => {
		const child = spawnPreview(4999, { ...process.env, ONLY_HERE: '1' }, ['--host', '127.0.0.1']);
		children.push(child);
		expect(child.spawnfile).toBe(process.execPath);
		expect(child.spawnargs.slice(1)).toEqual([
			'node_modules/vite/bin/vite.js',
			'preview',
			'--port',
			'4999',
			'--strictPort',
			'--host',
			'127.0.0.1'
		]);
		await stopPreview(child);
	});
});

describe('stopPreview', () => {
	it('resolves once its child has exited', async () => {
		const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']);
		children.push(child);
		await new Promise((r) => child.once('spawn', r));
		await stopPreview(child);
		expect(child.signalCode).toBe('SIGTERM');
	});

	// Room past the 5 s a SIGKILLed child is waited for, so a stop that never
	// sends it fails at its signal, not at the case's time limit.
	it(
		'kills a child that ignores SIGTERM once its grace has passed',
		{ timeout: 10_000 },
		async () => {
			const child = spawn(
				process.execPath,
				[
					'-e',
					"process.on('SIGTERM', () => {}); setInterval(() => {}, 1000); process.stdout.write('up')"
				],
				{ stdio: ['ignore', 'pipe', 'ignore'] }
			);
			children.push(child);
			await new Promise((r) => child.stdout!.once('data', r));
			const at = Date.now();
			await stopPreview(child, { graceMs: 300 });
			expect(Date.now() - at).toBeGreaterThanOrEqual(300);
			expect(child.signalCode).toBe('SIGKILL');
		}
	);

	it('resolves at once for no child, and for one that has exited', async () => {
		await stopPreview(null);
		await stopPreview(undefined);
		const child = spawn(process.execPath, ['-e', 'process.exit(0)']);
		await exited(child);
		await stopPreview(child);
		expect(child.exitCode).toBe(0);
	});
});
