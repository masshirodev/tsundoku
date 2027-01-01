import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * doc/TESTING.md's rule, "`vi.mock` and `vi.hoisted` sit at a spec's top
 * level", held as a case. Vitest moves every `vi.mock`, `vi.unmock` and
 * `vi.hoisted` to the top of its module wherever it is written, and only warns
 * for one inside a block; a later version refuses it, so a nested one turns
 * its file red on an upgrade. `vi.doMock` is not hoisted and may sit anywhere.
 *
 * The pattern is the doc's rg sweep byte for byte, and it reads one line at a
 * time, as rg does: over a whole file with the `m` flag, `^\s+` runs across a
 * blank line onto a call at the top level. This file calls no `vi` function,
 * and writes each example as a one-line string, so none of its own lines is
 * an indented call.
 */
const PATTERN = String.raw`^\s+((const|let|var) \w+ = (await )?)?vi\.(mock|unmock|hoisted)\(`;
const NESTED = new RegExp(PATTERN);

describe('vi.mock, vi.unmock and vi.hoisted sit at a spec’s top level', () => {
	it('the doc’s sweep asks rg this spec’s own pattern', () => {
		// Two copies of one pattern drift.
		const line = `\`rg -n '${PATTERN}' tests\``;
		expect(readFileSync('doc/TESTING.md', 'utf8').split('\n')).toContain(line);
	});

	it('counts an indented vi.mock, vi.unmock or vi.hoisted, bare or assigned', () => {
		const counted = [
			"\tvi.mock('$app/navigation', () => nav);",
			"\t\tvi.unmock('node:fs');",
			'  vi.hoisted(() => ({}));',
			'\tconst x = vi.hoisted(() => ({}));',
			'\tlet y = await vi.hoisted(async () => ({}));'
		];
		for (const line of counted) expect(NESTED.test(line), line).toBe(true);
	});

	it('does not count a call at the top level, a vi.doMock or a comment', () => {
		const notCounted = [
			"vi.mock('$app/navigation', () => nav);",
			"vi.unmock('node:fs');",
			'vi.hoisted(() => ({}));',
			'const x = vi.hoisted(() => ({}));',
			'let y = await vi.hoisted(async () => ({}));',
			"\tvi.doMock('sharp', () => ({ default: webSharp }));",
			"\t\tawait vi.doMock('node:fs', async () => ({}));",
			'\t// vi.mock( would be hoisted out of this block.'
		];
		for (const line of notCounted) expect(NESTED.test(line), line).toBe(false);
	});

	it('finds none in any .ts file under tests/, read from the disk', () => {
		const root = join(process.cwd(), 'tests');
		const files = (dir: string): string[] =>
			readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
				const path = join(dir, entry.name);
				if (entry.isDirectory()) return files(path);
				return entry.name.endsWith('.ts') ? [path] : [];
			});
		const found: string[] = [];
		for (const file of files(root))
			readFileSync(file, 'utf8')
				.split('\n')
				.forEach((line, i) => {
					if (NESTED.test(line))
						found.push(`${relative(process.cwd(), file)}:${i + 1}: ${line.trim()}`);
				});
		// The message is the list, so a spec that adds one names its line.
		expect(found, `${found.length} nested vi calls:\n${found.join('\n')}`).toEqual([]);
	});
});
