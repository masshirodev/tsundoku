import { execFileSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';

/**
 * The development fetcher, built for every run of the web suite
 * (doc/TESTING.md, "The web edition"). Every spec that calls `fetcherBrowser`
 * loads `build-fetcher/development/` (Firefox: `development-firefox/`), which
 * git ignores: a fresh worktree has none, and each such spec failed in a few
 * milliseconds for want of it. It is built every run, not only when missing,
 * so a run never tests a fetcher older than `src/lib/fetcher/` and what it
 * bundles; the build takes under a second, against the web build's minutes.
 *
 * `fetcher/build.ts` empties its own folders first and writes nothing under
 * `.svelte-kit/`, so it needs no build lock, but it is one runner at a time in
 * a checkout, as everything is. `fetcherBrowser`'s own check stays, for a run
 * that skips this setup.
 */
export default function globalSetup(): void {
	const started = performance.now();
	execFileSync(process.execPath, ['--experimental-strip-types', 'fetcher/build.ts', '--dev'], {
		env: { ...process.env, NODE_NO_WARNINGS: '1' },
		stdio: 'inherit'
	});
	const took = ((performance.now() - started) / 1000).toFixed(1);
	console.log(`The development fetcher, built for this run in ${took} s.`);
}
