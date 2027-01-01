import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

/**
 * `yarn run import`, `links`, `ranobe` and the timers run the first four
 * modules with Node's own type stripping, not through Vite. It refuses
 * TypeScript that needs compiling (parameter properties, enums), which Vitest
 * compiles happily, so only a real import under Node shows it: `node --check`
 * passes them. `ranobe.ts` shipped a parameter property once.
 *
 * The clip lane is here though no script loads it yet: `src/lib/in-line.ts`'
 * header and this smoke promise that the server code loads under type
 * stripping, and its `ClipError` once kept it out (with `Failed` beside it,
 * and `KeepError` in `highlights/pages.ts`, which it imports).
 */
const MODULES = [
	'src/lib/server/ranobe.ts',
	'src/lib/server/tracking.ts',
	'src/lib/server/catalogue.ts',
	'src/lib/server/import/index.ts',
	'src/lib/server/highlights/clips.ts'
];

describe('server modules under Node type stripping', () => {
	it('load under Node type stripping', () => {
		const code = MODULES.map((m) => `await import(${JSON.stringify(`./${m}`)});`).join('\n');
		const run = () =>
			execFileSync(
				process.execPath,
				['--experimental-strip-types', '--input-type=module', '-e', code],
				{
					env: { ...process.env, DATABASE_PATH: ':memory:', NODE_NO_WARNINGS: '1' },
					stdio: 'pipe'
				}
			);
		expect(run).not.toThrow();
	});
});
