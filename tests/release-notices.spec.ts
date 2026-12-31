import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
	EXTRA_NOTICES,
	NO_LICENCE_FILE,
	missingNotices,
	pkgNotice,
	walk,
	type Gathering
} from '../ops/release/notices.ts';

/**
 * The packages' half of a release's THIRD-PARTY-NOTICES.txt (doc/RELEASE.md,
 * "What `release` does", step 7), through the module release.ts writes it
 * with. No release is built here: the walk runs over scratch node_modules
 * folders, one of which holds this worktree's real libarchive-wasm. The
 * licence texts' lines are written below, never read from the system's
 * licence folders, which differ from one machine to the next.
 */
const root = fileURLToPath(new URL('../', import.meta.url));
// Under the worktree's temp/, not /tmp: /tmp is RAM on the workstation.
mkdirSync(join(root, 'temp'), { recursive: true });
const world = mkdtempSync(join(root, 'temp', 'release-notices-'));
afterAll(() => rmSync(world, { recursive: true, force: true }));

const gathering = (at: string, extras?: Gathering['extras']): Gathering => ({
	root: at,
	seen: new Set<string>(),
	parts: [],
	extras
});
const entryOf = (g: Gathering, key: string) => {
	const found = g.parts.filter((p) => p.startsWith(`${key}\n`));
	expect(found).toHaveLength(1);
	return found[0];
};
/** A made-up package under `nm`, with whatever files it is given. */
const fakePackage = (nm: string, name: string, files: Record<string, string> = {}) => {
	const d = join(nm, name);
	mkdirSync(d, { recursive: true });
	writeFileSync(
		join(d, 'package.json'),
		JSON.stringify({ name, version: '1.0.0', license: 'MIT' })
	);
	for (const [f, text] of Object.entries(files)) writeFileSync(join(d, f), text);
};

const installed = (name: string) =>
	JSON.parse(readFileSync(join(root, 'node_modules', name, 'package.json'), 'utf8')) as {
		version: string;
		license: string;
	};

describe("libarchive-wasm's notice", () => {
	const version = installed('libarchive-wasm').version;

	it('carries its MIT text and the licences of the libraries in its wasm, walked as the bundle is', () => {
		const nm = join(world, 'bundle', 'node_modules');
		mkdirSync(nm, { recursive: true });
		symlinkSync(join(root, 'node_modules', 'libarchive-wasm'), join(nm, 'libarchive-wasm'));
		const g = gathering(root);
		walk(nm, g);
		const text = entryOf(g, `libarchive-wasm@${version}`);
		expect(text).toContain('Licence: MIT');
		expect(text).not.toContain(NO_LICENCE_FILE);
		for (const line of [
			// MIT, naming the author package.json gives.
			'Permission is hereby granted, free of charge',
			'Copyright (c) ofk (https://github.com/ofk/)',
			// libarchive: BSD-2-Clause, and its .Z reader's University of California licence.
			'in this position and unchanged',
			'The Regents of the University of California',
			// zlib
			"This software is provided 'as-is'",
			// bzip2
			'bzip2/libbzip2 version 1.0.8 of 13 July 2019',
			// liblzma: 0BSD
			'Permission to use, copy, modify, and/or distribute this'
		])
			expect(text).toContain(line);
	});

	it('is the same when the build compiles it in instead', () => {
		const walked = gathering(root);
		const bundle = join(world, 'compiled', 'node_modules');
		mkdirSync(bundle, { recursive: true });
		symlinkSync(join(root, 'node_modules', 'libarchive-wasm'), join(bundle, 'libarchive-wasm'));
		walk(bundle, walked);
		const compiled = gathering(root);
		pkgNotice(join(root, 'node_modules', 'libarchive-wasm'), compiled);
		expect(compiled.parts).toEqual(walked.parts);
	});

	it('is written for the version installed, which package.json pins exactly', () => {
		const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
			dependencies: Record<string, string>;
		};
		expect(Object.keys(EXTRA_NOTICES)).toContain('libarchive-wasm');
		for (const [name, files] of Object.entries(EXTRA_NOTICES)) {
			const v = installed(name).version;
			// A range would let a new version in under the old notice.
			if (name in pkg.dependencies) expect(pkg.dependencies[name]).toBe(v);
			for (const f of files) {
				const first = readFileSync(join(root, f), 'utf8').split('\n')[0];
				expect(first.match(new RegExp(`^${name} (\\d+\\.\\d+\\.\\d+)\\b`))?.[1]).toBe(v);
			}
		}
	});
});

describe('a package whose text is completed by a file of the release', () => {
	const nm = join(world, 'made-up', 'node_modules');
	// Its own root, so the extra file is read from the checkout named, not from this tree.
	const checkout = join(world, 'made-up-checkout');
	mkdirSync(join(checkout, 'notes'), { recursive: true });
	writeFileSync(join(checkout, 'notes', 'with-own.txt'), 'THE EXTRA TEXT\n');
	writeFileSync(join(checkout, 'notes', 'without.txt'), 'ONLY THE EXTRA\n');
	fakePackage(nm, 'with-own', { LICENSE: 'THE OWN TEXT\n' });
	fakePackage(nm, 'without');
	fakePackage(nm, 'bare');
	const extras = { 'with-own': ['notes/with-own.txt'], without: ['notes/without.txt'] };
	const g = gathering(checkout, extras);
	beforeAll(() => walk(nm, g));

	it('gets its own file first, then the extra, a blank line apart', () => {
		const text = entryOf(g, 'with-own@1.0.0');
		expect(text).toContain('THE OWN TEXT\n\nTHE EXTRA TEXT');
		expect(text).toContain('notes/with-own.txt');
		expect(text).not.toContain(NO_LICENCE_FILE);
	});

	it('gets the extra alone when it ships nothing', () => {
		const text = entryOf(g, 'without@1.0.0');
		expect(text.endsWith('\n\nONLY THE EXTRA')).toBe(true);
		expect(text).not.toContain(NO_LICENCE_FILE);
	});

	it('keeps the old line, byte for byte, when there is neither', () => {
		expect(entryOf(g, 'bare@1.0.0')).toBe(`bare@1.0.0\nLicence: MIT\n${NO_LICENCE_FILE}`);
	});
});

describe('the files the release needs, checked right after the checkout', () => {
	const checkout = (lock: string, withFile: boolean) => {
		const d = mkdtempSync(join(world, 'checkout-'));
		writeFileSync(join(d, 'yarn.lock'), lock);
		if (withFile) {
			mkdirSync(join(d, 'notes'));
			writeFileSync(join(d, 'notes', 'pkg.txt'), 'text\n');
		}
		return d;
	};
	const extras = { pkg: ['notes/pkg.txt'] };
	const names = 'pkg@1.0.0:\n  version "1.0.0"\n';

	it('names a file the checkout lacks for a package its lockfile names', () => {
		expect(missingNotices(checkout(names, false), extras)).toEqual(['notes/pkg.txt']);
		expect(missingNotices(checkout(`"pkg@^1.0.0", "pkg@~1.0.0":\n`, false), extras)).toEqual([
			'notes/pkg.txt'
		]);
		expect(missingNotices(checkout(names, true), extras)).toEqual([]);
	});

	it('needs nothing for a package the lockfile does not name', () => {
		// An older tag, or a package whose name only starts the same, or a dependency line.
		const others = 'pkg-other@1.0.0:\n  dependencies:\n    pkg "1.0.0"\n';
		expect(missingNotices(checkout(others, false), extras)).toEqual([]);
	});

	it("finds every file this tree's lockfile needs", () => {
		expect(missingNotices(root)).toEqual([]);
	});

	it('runs in release.ts after the checkout and before the install and the builds', () => {
		const source = readFileSync(join(root, 'ops/release/release.ts'), 'utf8');
		const check = source.indexOf('missingNotices(src)');
		expect(check).toBeGreaterThan(source.indexOf("'worktree', 'add'"));
		expect(check).toBeLessThan(source.indexOf("'yarn', ['install'"));
	});
});
