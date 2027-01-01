import { describe, expect, it, vi } from 'vitest';

/**
 * Pins what vitest (4.1.11) does with several dynamic `import()`s of a
 * `vi.mock`ed module: one started while an earlier one is still pending gets
 * the module itself, not the stand-in, and once one has settled every later
 * one gets the stand-in, a turn later included. A spec whose code imports a
 * mocked module lazily from concurrent paths (dupes.ts' `deleting()`) can pass
 * or fail for the wrong reason (doc/TESTING.md, "Several `import()`s of a
 * `vi.mock`ed module"). Two small modules that import nothing, so the spec
 * opens no database: one with a sync factory, one with an async one.
 *
 * Should an upgrade turn this red, vitest changed: say what it does now in
 * that TESTING.md paragraph, and read dupes-many-db's 'one carrying-out at a
 * time' again, whose comment says why it asks its carry-outs apart.
 */

vi.mock('../src/lib/library/keep.ts', () => ({ KEEP_DAYS: 30, STAND_IN: true }));
vi.mock('../src/lib/library/settled.ts', async (importOriginal) => ({
	...(await importOriginal<typeof import('../src/lib/library/settled.ts')>()),
	STAND_IN: true
}));

const keep = async () =>
	'STAND_IN' in (await import('../src/lib/library/keep.ts')) ? 'mock' : 'real';
const settled = async () =>
	'STAND_IN' in (await import('../src/lib/library/settled.ts')) ? 'mock' : 'real';
const turn = () => new Promise((r) => setImmediate(r));

describe.each([
	['a sync factory', keep],
	['an async factory', settled]
])('vitest 4.1.11, with %s', (_, load) => {
	// Nothing in this file imports the module before this case, so its first
	// three are made cold, and the next three warm.
	it('hands the stand-in to only the first of three import()s made at once, cold or warm', async () => {
		expect(await Promise.all([load(), load(), load()])).toEqual(['mock', 'real', 'real']);
		expect(await Promise.all([load(), load(), load()])).toEqual(['mock', 'real', 'real']);
	});

	it('hands it to every import() started once one has settled, a turn apart', async () => {
		const out = [await load()];
		const later: Promise<string>[] = [];
		for (let i = 0; i < 3; i++) {
			later.push(load());
			await turn();
		}
		out.push(...(await Promise.all(later)));
		expect(out).toEqual(['mock', 'mock', 'mock', 'mock']);
	});
});
