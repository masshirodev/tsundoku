import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import setup from './vitest.global-setup';

/**
 * The unit suite leaves nothing in the system temp directory (doc/TESTING.md,
 * "Temporary folders"): the global setup points TMPDIR into the run's own
 * base, which its teardown removes, so a spec that `mkdtemp`s and never
 * cleans up still leaves nothing behind.
 */
const kept: Record<string, string | undefined> = {};
const NAMES = ['TMPDIR', 'TSUNDOKU_HOME', 'COVER_DIR', 'ENGINE_STORE'];

afterEach(() => {
	for (const name of NAMES) {
		if (kept[name] === undefined) delete process.env[name];
		else process.env[name] = kept[name];
	}
});

describe('temporary folders', () => {
	it("a spec's temp directory is inside the run's base, which the teardown removes", () => {
		expect(basename(tmpdir())).toBe('tmp');
		expect(basename(dirname(tmpdir()))).toMatch(/^tsundoku-specs-/);
	});

	it('a folder a spec made and never removed is gone after the teardown, and nothing is left beside it', () => {
		const outer = mkdtempSync(join(tmpdir(), 'leftovers-'));
		try {
			for (const name of NAMES) kept[name] = process.env[name];
			// A run started with this as its system temp, and none of the data folders set.
			process.env.TMPDIR = outer;
			for (const name of NAMES.slice(1)) delete process.env[name];
			const teardown = setup();
			// What a spec does: a folder of its own under the system temp, never removed.
			const forgotten = mkdtempSync(join(tmpdir(), 'tsundoku-forgotten-'));
			writeFileSync(join(forgotten, 'page.png'), 'x');
			expect(forgotten.startsWith(outer)).toBe(true);
			teardown();
			expect(readdirSync(outer)).toEqual([]);
		} finally {
			rmSync(outer, { recursive: true, force: true });
		}
	});
});
