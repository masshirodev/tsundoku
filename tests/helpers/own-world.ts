import { execFileSync, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { E2E_TOKEN } from '../../playwright.config';
import { test } from '../fixtures';
import { spawnPreview, startPreview, stopPreview } from '../highlights-preview';

/** Where the world's preview answers, filled in by its `beforeAll`. */
export type OwnWorld = { base: string };

/**
 * A describe's own server: a fresh seed in a folder of its own, served by a
 * preview of the build on a port the OS gives, so what its cases write (a
 * hide, a finish, a place, a reading that moves CONTINUE) reaches no other
 * spec, and nothing the shared database's flows write reaches its cases. The
 * describe's `baseURL` is the world's, so `page.goto('/')` goes there; a case
 * that needs the address itself reads `base` from what this returns, at test
 * time (it is empty until the hook has run).
 *
 * Call it inside a `test.describe`, never at a file's top level: its
 * `test.use` and its hooks belong to the describe they are called in, and at
 * the top level they would make the whole file's server this one. Nothing
 * happens at load (`playwright test --list` loads every file); the seed and
 * the preview are made in `beforeAll`, once per worker that runs the
 * describe, and both go in `afterAll`.
 *
 * - `name` names the world, its folder and its preview, in an error and in
 *   the line the next run's sweep says if it has to stop the preview (its
 *   record is one per process, `startPreview`). Give each world a name no
 *   other world in any file uses (`offline-hide`, `continue-work`), so either
 *   points at one describe.
 * - `only` is the one project the describe runs in; the others skip it whole,
 *   so no other project seeds or serves a world it never uses.
 *
 * The folder is a `mkdtempSync` under `tmpdir()`, which in a run is the run's
 * own folder (`tests/helpers/run-dir.ts`), so two workers, two files or two
 * runs never share one, whatever their names.
 *
 * The hook's budget, 90 s: `startPreview` polls up to 60 s before it fails
 * with "never answered", which names the cause, and the hook's timeout must
 * not pre-empt it, so the budget is those 60 s plus the seed's worst, with
 * room (the rule `install`'s 150 s keeps, doc/TESTING.md, "Load"). Measured
 * on its four worlds (offline-flow's two, continue-row's two) in a two-worker
 * tablet-portrait batch beside japanese-flow, deploy-reload and
 * text-reader-flow at a load of 9 to 10.6: the seed 1.5-2.1 s, the preview's
 * start 3.2-4.3 s; alone at 5-6.6, 1.2-1.4 s and 2.6-3.2 s. The 30 s left
 * after the poll's 60 s is some fourteen times the seed's worst.
 */
export function ownWorld(name: string, { only }: { only?: string } = {}): OwnWorld {
	const world: OwnWorld = { base: '' };
	let work = '';
	let server: ChildProcess | null = null;

	// eslint-disable-next-line no-empty-pattern -- Playwright needs the object pattern
	test.use({ baseURL: async ({}, use) => use(world.base) });

	// eslint-disable-next-line no-empty-pattern -- as above
	test.beforeAll(async ({}, info) => {
		test.skip(!!only && info.project.name !== only, 'once');
		test.setTimeout(90_000);
		const port = await new Promise<number>((resolve, reject) => {
			const probe = createServer();
			probe.once('error', reject);
			probe.listen(0, '127.0.0.1', () => {
				const { port } = probe.address() as AddressInfo;
				probe.close(() => resolve(port));
			});
		});
		world.base = `http://localhost:${port}`;
		work = mkdtempSync(join(tmpdir(), `tsundoku-e2e-world-${name}-`));
		mkdirSync(join(work, 'library'));
		const env = {
			...process.env,
			DATABASE_PATH: join(work, 'library.sqlite'),
			TSUNDOKU_HOME: join(work, 'home'),
			LIBRARY_ROOT: join(work, 'library')
		};
		execFileSync(process.execPath, ['--experimental-strip-types', 'scripts/seed.ts'], {
			env: { ...env, NODE_NO_WARNINGS: '1' },
			stdio: 'pipe'
		});
		// Assigned inside `start`, so `afterAll` reaches it even while the poll waits.
		await startPreview(
			() =>
				(server = spawnPreview(port, {
					...env,
					TSUNDOKU_TOKEN: E2E_TOKEN,
					TSUNDOKU_ANILIST: 'off'
				})),
			world.base,
			`the ${name} world’s preview`
		);
	});

	test.afterAll(async () => {
		await stopPreview(server);
		server = null;
		if (work) rmSync(work, { recursive: true, force: true });
		work = '';
	});

	return world;
}
