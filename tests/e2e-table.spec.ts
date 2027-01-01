import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
	alternatives,
	batchBlobs,
	blobsByFile,
	DELIBERATE,
	documentedSkip,
	deliberateList,
	FIXTURE_PATTERN,
	headerText,
	fixtureProblems,
	fixtureUse,
	pastHeaders,
	problems,
	projectsByFile,
	readRows,
	rebuild,
	refreshedFiles,
	render,
	renderFixtures,
	runsOn,
	testTitles,
	writeFixtures
} from '../scripts/e2e-table.ts';

/**
 * doc/TESTING.md's e2e table against Playwright's own list of files and
 * projects: a spec file without a row, a row for a file that is gone,
 * or a "Runs on" the config does not say fails here, and
 * `yarn run e2e:table` writes the fix.
 */

const doc = (rows: string[]) =>
	[
		'before',
		'<!-- e2e-table:start -->',
		'',
		'| Spec | Runs on | Why |',
		'| --- | --- | --- |',
		...rows,
		'',
		'<!-- e2e-table:end -->',
		'after'
	].join('\n');

const files = new Map([
	['a.e2e.ts', new Set(['tablet-portrait', 'tablet-landscape', 'phone', 'desktop'])],
	['b-flow.e2e.ts', new Set(['tablet-portrait'])],
	['tv-c.e2e.ts', new Set(['tv'])]
]);

describe('the e2e table', () => {
	it('names the four devices as one, and every other project by name', () => {
		expect(runsOn(files.get('a.e2e.ts')!)).toBe('devices');
		expect(runsOn(new Set([...files.get('a.e2e.ts')!, 'tv']))).toBe('devices, tv');
		expect(runsOn(new Set(['tv', 'tablet-portrait']))).toBe('tablet-portrait, tv');
		expect(runsOn(new Set(['browse']))).toBe('browse');
	});

	it('is current when every file has one row and the projects agree', () => {
		const ok = doc([
			'| `a.e2e.ts` | devices | Read-only. |',
			'| `b-flow.e2e.ts`, `tv-c.e2e.ts` | tablet-portrait, tv | Two in one row. |'
		]);
		expect(problems(ok, files)).toEqual([]);
	});

	it('names a missing file, a gone one, a doubled one and a wrong project', () => {
		const stale = doc([
			'| `a.e2e.ts` | all | Read-only. |',
			'| `gone.e2e.ts`, `b-flow.e2e.ts` | tablet-portrait | Writes. |',
			'| `b-flow.e2e.ts` | tablet-portrait | Again. |'
		]);
		expect(problems(stale, files).sort()).toEqual(
			[
				'a.e2e.ts: runs on "devices", the table says "all"',
				'b-flow.e2e.ts: in 2 rows',
				'gone.e2e.ts: has a row, but no such spec',
				'tv-c.e2e.ts: no row'
			].sort()
		);
	});

	/** A header reader and a past reader over fixed answers, with no file and no git. */
	const fakes = (now: Record<string, string>, had: Record<string, string[]> = {}) => ({
		header: (f: string) => now[f] ?? 'No header comment: say what this file covers.',
		past: vi.fn(
			(asked: string[]) => new Map(asked.filter((f) => f in had).map((f) => [f, new Set(had[f])]))
		)
	});

	it('rebuilds by keeping each row’s Why, dropping gone files and adding new ones', () => {
		const rows = readRows(
			doc(['| `a.e2e.ts` | all | Kept \\| with a bar. |', '| `gone.e2e.ts` | phone | Gone. |'])
		);
		const { header, past } = fakes({ 'a.e2e.ts': 'A now.', 'b-flow.e2e.ts': 'B from its header.' });
		const table = render(
			rebuild(rows, new Map([...files].filter(([f]) => f !== 'tv-c.e2e.ts')), header, past),
			files
		);
		expect(table.split('\n').slice(2)).toEqual([
			'| `a.e2e.ts` | devices | Kept \\| with a bar. |',
			'| `b-flow.e2e.ts` | tablet-portrait | B from its header. |'
		]);
	});

	it('refreshes a Why that is an earlier header of its file, and keeps one a person wrote', () => {
		const two = new Map([
			['a.e2e.ts', new Set(['phone'])],
			['b.e2e.ts', new Set(['phone'])]
		]);
		const before = [
			{ files: ['a.e2e.ts'], why: 'Old a.' },
			{ files: ['b.e2e.ts'], why: 'Written by hand.' }
		];
		const { header, past } = fakes(
			{ 'a.e2e.ts': 'New a.', 'b.e2e.ts': 'New b.' },
			{ 'a.e2e.ts': ['Old a.'], 'b.e2e.ts': ['Old b.'] }
		);
		const after = rebuild(before, two, header, past);
		expect(after).toEqual([
			{ files: ['a.e2e.ts'], why: 'New a.' },
			{ files: ['b.e2e.ts'], why: 'Written by hand.' }
		]);
		// Asked once, for both rows that differ from their header now.
		expect(past).toHaveBeenCalledTimes(1);
		expect(past).toHaveBeenCalledWith(['a.e2e.ts', 'b.e2e.ts']);
		// The write names the refreshed row, and only it.
		expect(refreshedFiles(before, after)).toEqual(['a.e2e.ts']);
		// Run again on its own output, nothing moves: the header now is the Why.
		expect(rebuild(after, two, header, past)).toEqual(after);
	});

	it('keeps a row of several files, even when its Why is one file’s earlier header', () => {
		const two = new Map([
			['a.e2e.ts', new Set(['phone'])],
			['b.e2e.ts', new Set(['phone'])]
		]);
		const { header, past } = fakes(
			{ 'a.e2e.ts': 'New a.', 'b.e2e.ts': 'New b.' },
			{ 'a.e2e.ts': ['Old a.'], 'b.e2e.ts': ['Old b.'] }
		);
		const group = [{ files: ['a.e2e.ts', 'b.e2e.ts'], why: 'Old a.' }];
		expect(rebuild(group, two, header, past)).toEqual(group);
		// A group whose other files are gone is a one-file row from this write
		// on, so this write judges it as one: its Why, an earlier header of its
		// file, is refreshed now and named, and the next write changes nothing.
		const shrunk = [{ files: ['a.e2e.ts', 'gone.e2e.ts'], why: 'Old a.' }];
		const first = rebuild(shrunk, two, header, past);
		expect(first).toEqual([
			{ files: ['a.e2e.ts'], why: 'New a.' },
			{ files: ['b.e2e.ts'], why: 'New b.' }
		]);
		expect(refreshedFiles(shrunk, first)).toEqual(['a.e2e.ts']);
		expect(rebuild(first, two, header, past)).toEqual(first);
	});

	it('leaves a row that is its header now alone, and asks no history for it', () => {
		const one = new Map([
			['a.e2e.ts', new Set(['phone'])],
			['b.e2e.ts', new Set(['phone'])]
		]);
		const { header, past } = fakes(
			{ 'a.e2e.ts': 'A now.', 'b.e2e.ts': 'B now.' },
			{ 'a.e2e.ts': ['A now.'], 'b.e2e.ts': ['Old b.'] }
		);
		const rows = [
			{ files: ['a.e2e.ts'], why: 'A now.' },
			{ files: ['b.e2e.ts'], why: 'Old b.' }
		];
		expect(rebuild(rows, one, header, past)).toEqual([
			{ files: ['a.e2e.ts'], why: 'A now.' },
			{ files: ['b.e2e.ts'], why: 'B now.' }
		]);
		expect(past).toHaveBeenCalledWith(['b.e2e.ts']);
		past.mockClear();
		rebuild([rows[0]], new Map([['a.e2e.ts', new Set(['phone'])]]), header, past);
		expect(past).not.toHaveBeenCalled();
	});

	it('reads a header’s bar as the table writes it, past and present alike', () => {
		const file = (sentence: string) => `/**\n * ${sentence}\n * More.\n */\ntest('x', () => {});\n`;
		expect(headerText(file('Old: a | b.'))).toBe('Old: a \\| b.');
		// The doc's row holds the bar escaped; readRows keeps it so.
		const rows = readRows(doc(['| `a.e2e.ts` | phone | Old: a \\| b. |']));
		expect(rows[0].why).toBe('Old: a \\| b.');
		const refreshed = rebuild(
			rows,
			new Map([['a.e2e.ts', new Set(['phone'])]]),
			() => headerText(file('New: c | d.')),
			() => new Map([['a.e2e.ts', new Set([headerText(file('Old: a | b.'))])]])
		);
		expect(refreshed).toEqual([{ files: ['a.e2e.ts'], why: 'New: c \\| d.' }]);
	});

	it('finds every header a file of this repository had, at any clone depth, and none for the rest', () => {
		// The file is picked at run time, the first e2e file at HEAD with a
		// header, so no file's name or words are pinned here. Any file serves:
		// `-m` lists a merge's own changes, and a shallow clone's oldest commit
		// lists every file it holds as added, so the header a file has at HEAD
		// is one version the history names, however shallow the clone. HEAD,
		// not the disk: a file not committed yet has no history to find.
		const git = (args: string[]) =>
			execFileSync('git', args, { cwd: process.cwd(), encoding: 'utf8' });
		const placeholder = headerText('');
		let file = '';
		let atHead = placeholder;
		for (const path of git(['ls-tree', '--name-only', 'HEAD', 'tests/']).split('\n')) {
			if (!path.endsWith('.e2e.ts')) continue;
			atHead = headerText(git(['show', `HEAD:${path}`]));
			if (atHead === placeholder) continue;
			file = path.slice('tests/'.length);
			break;
		}
		expect(file, 'an e2e file at HEAD with a header comment').not.toBe('');
		// Were headerText to read nothing, every header would be the placeholder
		// and the containment below would hold with nothing found.
		expect(atHead).not.toBe(placeholder);
		const had = pastHeaders([file, 'no-such.e2e.ts']);
		expect(had.get(file)).toContain(atHead);
		expect(had.get(file)).not.toContain('A sentence no header ever had.');
		expect(had.get('no-such.e2e.ts') ?? new Set()).toEqual(new Set());
		// Outside any repository (a folder never made), it answers nothing and throws nothing.
		const nowhere = join(tmpdir(), `e2e-table-no-such-root-${process.pid}`);
		expect(pastHeaders([file], nowhere)).toEqual(new Map());
	});

	it('reads git’s answers: a deletion is no version, and a blob is cut by bytes, not characters', () => {
		const zero = '0'.repeat(40);
		const [x, y, z] = ['1', '2', '3'].map((d) => d.repeat(40));
		const raw = [
			`:100644 100644 ${x} ${y} M`,
			'tests/a.e2e.ts',
			`:100644 000000 ${y} ${zero} D`,
			'tests/a.e2e.ts',
			`:000000 100644 ${zero} ${z} A`,
			'tests/b.e2e.ts',
			''
		].join('\0');
		expect(blobsByFile(raw)).toEqual(
			new Map([
				['a.e2e.ts', new Set([y])],
				['b.e2e.ts', new Set([z])]
			])
		);
		const blobs = ['/** First. */\n', '/** A → b — c · d … */\n', '/** Last. */\n'];
		const out = Buffer.concat([
			...blobs.slice(0, 2).map((b) => Buffer.from(`${x} blob ${Buffer.byteLength(b)}\n${b}\n`)),
			Buffer.from(`${zero} missing\n`),
			Buffer.from(`${z} blob ${Buffer.byteLength(blobs[2])}\n${blobs[2]}\n`)
		]);
		expect(batchBlobs(out)).toEqual(blobs);
	});

	it('finds the skip expression in a doc, and splits it at its top level only', () => {
		const load = (line: string) => ['### Load', '', '```sh', line, '  npx playwright test', '```'];
		expect(documentedSkip(load("  PLAYWRIGHT_SKIP='a (b|c) d|e \\| f' \\").join('\n'))).toBe(
			'a (b|c) d|e \\| f'
		);
		expect(documentedSkip(load('  npx playwright test').join('\n'))).toBeNull();
		// The doc's own example of the form is a `text` block, not a live one.
		expect(
			documentedSkip("```text\nPLAYWRIGHT_SKIP='<a title>' npx playwright test\n```")
		).toBeNull();
		// A form it cannot read is an error, not "no expression": the check on
		// the expression would otherwise pass having checked nothing.
		for (const line of [
			'  PLAYWRIGHT_SKIP="a|b" \\',
			"  export PLAYWRIGHT_SKIP='a|b'",
			'  PLAYWRIGHT_SKIP=a npx playwright test'
		]) {
			expect(() => documentedSkip(load(line).join('\n'))).toThrow(/PLAYWRIGHT_SKIP='…'/);
		}
		expect(alternatives('a (b|c) d|e \\| f|[|]x')).toEqual(['a (b|c) d', 'e \\| f', '[|]x']);
		expect(alternatives('one title')).toEqual(['one title']);
	});

	it('lists every file the config collects, whatever one run skips', { timeout: 120_000 }, () => {
		// A gate exports doc/TESTING.md's expression for the whole unit run too.
		// Here every test is left out, so a table that obeyed it would be empty.
		const all = projectsByFile();
		const before = process.env.PLAYWRIGHT_SKIP;
		process.env.PLAYWRIGHT_SKIP = '.';
		try {
			expect(projectsByFile()).toEqual(all);
		} finally {
			if (before === undefined) delete process.env.PLAYWRIGHT_SKIP;
			else process.env.PLAYWRIGHT_SKIP = before;
		}
	});

	it('the doc’s skip expression names only tests that exist', { timeout: 120_000 }, () => {
		// The doc is the one copy, so no stale list here goes on skipping
		// tests already fixed. Vacuous while no red is filed, since there is no
		// expression to check; a form documentedSkip() cannot read throws above
		// rather than reading as none. Each alternative is matched against a
		// test's own title, not its file or describe (doc/TESTING.md, "Load").
		const expression = documentedSkip(readFileSync('doc/TESTING.md', 'utf8'));
		if (expression === null) return;
		const titles = [...testTitles()];
		const stale = alternatives(expression).filter((alt) => {
			const re = new RegExp(alt);
			return !titles.some((t) => re.test(t));
		});
		expect(stale, 'an alternative that matches no title: take it out of "Load"').toEqual([]);
	});

	it('splits spec files by whose `test` they import, as the doc’s loop does', () => {
		const dir = mkdtempSync(join(tmpdir(), 'e2e-fixture-use-'));
		try {
			const files: Record<string, string> = {
				'a.e2e.ts': "import { expect, test } from './fixtures';",
				'b.e2e.ts': "import { test, expect, type Page } from './helpers/hydrated';",
				'c.e2e.ts': "import { expect, test } from '@playwright/test';",
				'd.e2e.ts':
					"import { test as plain } from '@playwright/test';\nimport { expect, test } from './fixtures';",
				'e.e2e.ts':
					"import { expect } from './fixtures';\nimport { test } from '@playwright/test';",
				'f.spec.ts': "import { test } from './fixtures';",
				// Prettier's wrap of an import past the print width.
				'g.e2e.ts':
					"import {\n\texpect,\n\tscreenSettled,\n\ttest,\n\ttype Page\n} from './fixtures';",
				'h.e2e.ts': "import {\n\thydrated,\n\ttest\n} from './helpers/hydrated';\n",
				// `type` only: no `test` at run time.
				'i.e2e.ts':
					"import type { test } from './fixtures';\nimport { expect } from '@playwright/test';",
				'j.e2e.ts': "import { expect, type test } from './fixtures';",
				'k.e2e.ts': "import {\n\texpect,\n\ttype test\n} from './fixtures';",
				// A wrapped import of `expect` alone, beside `@playwright/test`'s `test`.
				'l.e2e.ts':
					"import {\n\texpect,\n\tscreenSettled\n} from './fixtures';\nimport { test } from '@playwright/test';",
				// A name with `test` inside it is not `test`.
				'm.e2e.ts': "import { expect, testInfo } from './fixtures';"
			};
			for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
			expect(fixtureUse(dir)).toEqual({
				using: ['a', 'b', 'd', 'g', 'h'],
				not: ['c', 'e', 'i', 'j', 'k', 'l', 'm']
			});
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	const fixturesDoc = (block: string) =>
		[
			'- **On purpose, to act before hydration:** `c` and `e`.',
			'',
			'<!-- e2e-fixtures:start -->',
			'',
			block,
			'',
			'<!-- e2e-fixtures:end -->',
			'after'
		].join('\n');
	const use = { using: ['a', 'b', 'd'], not: ['c', 'e', 'g', 'h'] };

	it('writes the fixtures’ count, and lists as unmoved every file off them the doc does not name', () => {
		expect(deliberateList(fixturesDoc(''))).toEqual(['c', 'e']);
		// An "On purpose" bullet that names nobody is a list of none, not an error.
		const none = fixturesDoc('').replace('`c` and `e`.', 'none.');
		expect(deliberateList(none)).toEqual([]);
		expect(writeFixtures(none, use)).toContain(
			'with no reason to stay (4):** `c`, `e`, `g` and `h`.'
		);
		const written = writeFixtures(fixturesDoc('**77 of the 94** typed by hand'), use);
		expect(written).toContain('**3 of the 7 e2e files take `test` from `tests/fixtures.ts`**');
		expect(written).toContain('the other 4 take `@playwright/test`');
		expect(written).toContain('- **Never moved over, with no reason to stay (2):** `g` and `h`.');
		expect(written.endsWith('<!-- e2e-fixtures:end -->\nafter')).toBe(true);
		// Writing what is already written changes nothing: the merge's step is idempotent.
		expect(writeFixtures(written, use)).toBe(written);
		expect(fixtureProblems(written, use)).toEqual({ stale: [], deliberate: [] });
		expect(renderFixtures({ using: ['a'], not: ['c'] }, ['c'])).toContain(
			'with no reason to stay (0):** none.'
		);
	});

	it('calls a hand-edited count, or a new file off the fixtures, stale; a moved deliberate file needs a person', () => {
		const written = writeFixtures(fixturesDoc(''), use);
		const edited = written.replace('**3 of the 7', '**4 of the 7');
		expect(fixtureProblems(edited, use).stale).toHaveLength(1);
		// Another branch's new file off the fixtures: the generator would list it.
		const grown = { using: use.using, not: [...use.not, 'i'] };
		expect(fixtureProblems(written, grown).stale).toHaveLength(1);
		expect(fixtureProblems(writeFixtures(written, grown), grown).stale).toEqual([]);
		// A deliberate file that took the fixtures' test, and one that is gone.
		const moved = { using: [...use.using, 'c'], not: ['g', 'h'] };
		expect(fixtureProblems(writeFixtures(written, moved), moved).deliberate).toEqual([
			'c: on the "On purpose" list, but it takes the fixtures\' test',
			'e: on the "On purpose" list, but there is no such e2e file'
		]);
		expect(fixtureProblems('no markers', use).stale).toHaveLength(1);
		expect(() => writeFixtures('no markers', use)).toThrow(/e2e-fixtures:start/);
	});

	it('the doc’s loop asks rg the generator’s own pattern', () => {
		// Two copies of one pattern drift (both missed a wrapped import).
		const line = `for f in tests/*.e2e.ts; do rg -UPq '${FIXTURE_PATTERN}' "$f" || echo "$f"; done`;
		expect(readFileSync('doc/TESTING.md', 'utf8').split('\n')).toContain(line);
	});

	it('the doc’s count of hydrated.ts’s importers counts importers, not mentions', () => {
		// `rg -l "helpers/hydrated'" tests/` would also count this spec's
		// fixture strings and hydrated.ts's own comment.
		const command = String.raw`rg -l "from '\./helpers/hydrated'" tests/*.e2e.ts | wc -l`;
		expect(readFileSync('doc/TESTING.md', 'utf8').split('\n')).toContain(command);
		expect(readFileSync('tests/helpers/hydrated.ts', 'utf8')).toContain(command);
		// What the command's pattern selects is exactly the files with an import
		// statement from it, wrapped or not.
		const counted = new RegExp(String.raw`from '\./helpers/hydrated'`);
		const imports = /^import\s[^;]*?from\s*'\.\/helpers\/hydrated'/m;
		const files = fixtureUse();
		for (const name of [...files.using, ...files.not]) {
			const text = readFileSync(`tests/${name}.e2e.ts`, 'utf8');
			expect(counted.test(text), name).toBe(imports.test(text));
		}
		expect(counted.test(readFileSync('tests/e2e-table.spec.ts', 'utf8'))).toBe(true);
	});

	it('the fixtures’ count in the doc is what the generator writes from the files', () => {
		// Written, not hand-typed: a typed count goes stale with another
		// branch's new files before it can merge.
		const { stale } = fixtureProblems(readFileSync('doc/TESTING.md', 'utf8'), fixtureUse());
		expect(stale, 'run `yarn run e2e:table`').toEqual([]);
	});

	it('every file the doc names as off the fixtures on purpose still is', () => {
		const { deliberate } = fixtureProblems(readFileSync('doc/TESTING.md', 'utf8'), fixtureUse());
		// The bullet must be there, so a renamed one is not read as "none on
		// purpose"; it may name no file.
		expect(readFileSync('doc/TESTING.md', 'utf8')).toContain(DELIBERATE);
		expect(deliberate, 'doc/TESTING.md, "On purpose": take it off the list').toEqual([]);
	});

	it('lists every spec file, on the projects the config gives it', { timeout: 120_000 }, () => {
		const wrong = problems(readFileSync('doc/TESTING.md', 'utf8'), projectsByFile());
		expect(wrong, 'run `yarn run e2e:table`').toEqual([]);
	});
});
