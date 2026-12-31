import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The npm half of THIRD-PARTY-NOTICES.txt (doc/RELEASE.md, "What `release`
 * does", step 7): each package's entry, with its own licence file and then
 * the files below that complete it. release.ts writes the bundle's notices
 * through these, and tests/release-notices.spec.ts runs the same code.
 */

/**
 * Per package name, the files to add after the package's own licence file,
 * relative to the checkout being built: what a package carries without
 * shipping its text. libarchive-wasm ships no licence file at all, and its
 * wasm holds libarchive, zlib, bzip2 and liblzma. Each file's first line
 * names the version it was written for, which the spec holds against the
 * installed package.
 */
export const EXTRA_NOTICES: Readonly<Record<string, readonly string[]>> = {
	'libarchive-wasm': ['ops/release/notices/libarchive-wasm.txt']
};

export const NO_LICENCE_FILE = '(no licence file shipped by the project)';

/** One component's entry: its title, `Licence:` line, an optional note, then the text. */
export function entry(title: string, licence: string, text: string | null, note = ''): string {
	return [title, `Licence: ${licence}`, note, text ? `\n${text.trim()}` : NO_LICENCE_FILE]
		.filter(Boolean)
		.join('\n');
}

/** A folder's first top-level licence, copying or notice file, or null. */
export function licenceText(folder: string): string | null {
	const f = existsSync(folder)
		? readdirSync(folder).find((n) => /^(licen[cs]e|copying|notice)/i.test(n))
		: undefined;
	return f ? readFileSync(join(folder, f), 'utf8') : null;
}

/** What a run of the package walk shares: where the extras live, and what it wrote. */
export interface Gathering {
	/** The checkout being built: EXTRA_NOTICES' paths are read from it, never from the script's tree. */
	root: string;
	/** `name@version` of every package already written, so each is written once. */
	seen: Set<string>;
	/** The entries, in order. */
	parts: string[];
	/** Defaults to EXTRA_NOTICES. */
	extras?: Readonly<Record<string, readonly string[]>>;
}

/** The package at `folder`, once per name and version. */
export function pkgNotice(folder: string, g: Gathering): void {
	const p = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')) as {
		name: string;
		version: string;
		license?: string;
	};
	const key = `${p.name}@${p.version}`;
	if (g.seen.has(key)) return;
	g.seen.add(key);
	const extra = (g.extras ?? EXTRA_NOTICES)[p.name] ?? [];
	const texts = [licenceText(folder), ...extra.map((f) => readFileSync(join(g.root, f), 'utf8'))]
		.filter((t): t is string => t !== null)
		.map((t) => t.trim());
	// The `Licence:` line is package.json's, which names only the package's
	// own code: say where the rest of the text comes from.
	const note = extra.length
		? `The text below is completed from tsundoku's ${extra.join(', ')}: what the package carries and ships no licence text for.`
		: '';
	g.parts.push(entry(key, p.license ?? 'see text', texts.join('\n\n') || null, note));
}

/** Every package under a node_modules folder, nested ones included. */
export function walk(nm: string, g: Gathering): void {
	if (!existsSync(nm)) return;
	for (const n of readdirSync(nm)) {
		if (n.startsWith('.')) continue;
		const d = join(nm, n);
		if (n.startsWith('@')) {
			for (const s of readdirSync(d)) {
				pkgNotice(join(d, s), g);
				walk(join(d, s, 'node_modules'), g);
			}
		} else if (existsSync(join(d, 'package.json'))) {
			pkgNotice(d, g);
			walk(join(d, 'node_modules'), g);
		}
	}
}

/**
 * The extra files the checkout at `root` lacks, for the packages its
 * yarn.lock names. release.ts asks right after the checkout: the notices are
 * written at the end of each platform, after every build, too late for a
 * missing file to be cheap. A package the lockfile doesn't name (a tag from
 * before it was added) needs no file.
 */
export function missingNotices(
	root: string,
	extras: Readonly<Record<string, readonly string[]>> = EXTRA_NOTICES
): string[] {
	const lock = readFileSync(join(root, 'yarn.lock'), 'utf8');
	return Object.entries(extras)
		.filter(([name]) => lockNames(lock, name))
		.flatMap(([, files]) => files.filter((f) => !existsSync(join(root, f))));
}

/**
 * Whether a yarn v1 lockfile has an entry for `name`: an unindented line that
 * starts `name@…` or `"name@…"` (an entry's own dependencies are indented).
 */
function lockNames(lock: string, name: string): boolean {
	const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	return new RegExp(`^"?${esc}@`, 'm').test(lock);
}
