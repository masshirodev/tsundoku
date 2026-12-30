import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { parse } from 'svelte/compiler';
import { describe, expect, it } from 'vitest';

/**
 * A footer pinned at a screen's foot sits on the save band's stack, not under
 * it: its `bottom` reads `--save-band-h` (doc/WAITING.md, "The stack covers
 * nothing: sheets sit above it"). Read from every component's stylesheet with
 * Svelte's own parser, so a footer inside `@media`, `@supports` or a nested
 * rule is seen as well as a plain one, and a new footer that forgets the band
 * fails here before any screen is drawn.
 */

type Decl = { property: string; value: string };

type Rule = {
	file: string;
	/** As written, whitespace collapsed; a nested rule's is its parents' and its own. */
	selector: string;
	/** The at-rules around it, outermost first (`@media (…)`). */
	at: string[];
	position?: string;
	bottoms: Decl[];
};

type Footer = { file: string; selector: string; at: string[]; value: string };

/** The properties that can set a box's bottom edge. */
const BOTTOM = new Set(['bottom', 'inset', 'inset-block', 'inset-block-end']);

type CssNode = {
	type: string;
	name?: string;
	prelude?: string | { start: number; end: number };
	property?: string;
	value?: string;
	block?: { children: CssNode[] } | null;
};

const rulesOf = (file: string, source: string): Rule[] => {
	const css = parse(source, { modern: true }).css as { children: CssNode[] } | null;
	if (!css) return [];
	const rules: Rule[] = [];
	const visit = (nodes: CssNode[], at: string[], parents: string[]) => {
		for (const node of nodes) {
			if (node.type === 'Atrule') {
				const prelude = typeof node.prelude === 'string' ? node.prelude : '';
				visit(node.block?.children ?? [], [...at, `@${node.name} ${prelude}`.trim()], parents);
			} else if (node.type === 'Rule' && node.prelude && typeof node.prelude === 'object') {
				const own = source.slice(node.prelude.start, node.prelude.end).replace(/\s+/g, ' ').trim();
				const selectors = [...parents, own];
				const children = node.block?.children ?? [];
				const decls = children.filter((c) => c.type === 'Declaration') as Required<
					Pick<CssNode, 'property' | 'value'>
				>[];
				rules.push({
					file,
					selector: selectors.join(' '),
					at,
					position: decls.find((d) => d.property.toLowerCase() === 'position')?.value.trim(),
					bottoms: decls
						.filter((d) => BOTTOM.has(d.property.toLowerCase()))
						.map((d) => ({ property: d.property.toLowerCase(), value: d.value.trim() }))
				});
				visit(
					children.filter((c) => c.type !== 'Declaration'),
					at,
					selectors
				);
			}
		}
	};
	visit(css.children, [], []);
	return rules;
};

/** A value's top-level words: `calc(64px + var(--x))` stays one. */
const words = (value: string): string[] => {
	const out: string[] = [];
	let depth = 0;
	let word = '';
	for (const ch of value.replace(/!important\s*$/i, '').trim()) {
		if (ch === '(') depth++;
		if (ch === ')') depth--;
		if (/\s/.test(ch) && depth === 0) {
			if (word) out.push(word);
			word = '';
		} else word += ch;
	}
	if (word) out.push(word);
	return out;
};

/** The bottom a declaration sets, by the shorthands' own rules, or none. */
const bottomOf = ({ property, value }: Decl): string | undefined => {
	const w = words(value);
	if (property === 'bottom' || property === 'inset-block-end') return w.join(' ');
	// inset-block: start [end]; inset: top [right [bottom [left]]].
	if (property === 'inset-block') return w[1] ?? w[0];
	if (property === 'inset') return w.length >= 3 ? w[2] : w[0];
	return undefined;
};

const sticky = (position?: string) => position !== undefined && /\bsticky\b/.test(position);

/**
 * Every sticky rule that sets a bottom edge. Rules are joined by file and
 * selector, so `position: sticky` in one and `bottom: 0` in a media query's
 * override of the same selector are one footer; a rule of that selector that
 * sets another position (`fixed` below a width) is another box, and its
 * bottom is not the footer's.
 */
const footersOf = (rules: Rule[]): Footer[] => {
	const groups = new Map<string, Rule[]>();
	for (const rule of rules) {
		const key = `${rule.file}\n${rule.selector}`;
		groups.set(key, [...(groups.get(key) ?? []), rule]);
	}
	return [...groups.values()]
		.filter((group) => group.some((r) => sticky(r.position)))
		.flatMap((group) =>
			group
				.filter((r) => r.position === undefined || sticky(r.position))
				.flatMap((r) => r.bottoms.map((d) => ({ rule: r, value: bottomOf(d) })))
				.filter(({ value }) => value !== undefined && value !== 'auto')
				.map(({ rule, value }) => ({
					file: rule.file,
					selector: rule.selector,
					at: rule.at,
					value: value!
				}))
		);
};

const readsBand = (footer: Footer) => footer.value.includes('--save-band-h');

/**
 * The footers that sit at the foot on purpose, each for the reason
 * doc/WAITING.md gives. Keyed by file and selector as written, never by line.
 */
const ALLOWED: { file: string; selector: string; why: string }[] = [
	{
		file: 'src/routes/duplicates/many/Confirm.svelte',
		selector: '.two',
		why: 'sticky inside a Sheet, which already sits on the stack (doc/WAITING.md, "`duplicates/many/Confirm.svelte`\'s `.two` footer … is exempt")'
	},
	{
		file: 'src/routes/read/[entry]/VideoPlayer.svelte',
		selector: '.player:not(.filled) .servers.over .foot',
		why: 'the layout mounts no SaveBand under /read (doc/WAITING.md, "The readers\' own sheets and menus … are exempt")'
	}
];

const allowed = (f: Footer) => ALLOWED.some((a) => a.file === f.file && a.selector === f.selector);

const say = (f: Footer) => `${f.file} ${[...f.at, f.selector].join(' { ')} { bottom: ${f.value} }`;

const svelteFiles = (dir: string): string[] =>
	readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
		const path = join(dir, e.name);
		if (e.isDirectory()) return e.name === 'paraglide' ? [] : svelteFiles(path);
		return e.name.endsWith('.svelte') ? [relative('.', path)] : [];
	});

const footersIn = (sources: Record<string, string>) =>
	footersOf(Object.entries(sources).flatMap(([file, source]) => rulesOf(file, source)));

describe('a sticky footer', () => {
	const files = svelteFiles('src');
	const rules = files.flatMap((file) => rulesOf(file, readFileSync(file, 'utf8')));
	const footers = footersOf(rules);

	it('is read from every component', () => {
		expect(files).toContain('src/routes/words/+page.svelte');
		expect(files.filter((f) => f.startsWith('src/lib/paraglide/'))).toEqual([]);
		// doc/WAITING.md's footers that read the band, every one: a walk that
		// missed a file, an `@media` block or a value would lose one of them.
		const reading = footers.filter(readsBand).map((f) => `${f.file} ${f.selector}`);
		expect(reading).toEqual(
			expect.arrayContaining([
				'src/routes/words/+page.svelte .actions',
				'src/routes/duplicates/+page.svelte .actions',
				'src/routes/duplicates/many/+page.svelte .settle',
				'src/routes/duplicates/many/+page.svelte .hint',
				'src/routes/settings/save/+page.svelte .confirm',
				'src/routes/settings/phone/+page.svelte .foot',
				'src/routes/import/+layout.svelte .imp :global(.confirm)',
				'src/routes/links/+page.svelte .actions',
				'src/routes/links/+page.svelte .tools',
				'src/routes/browse/[source]/FilterForm.svelte .foot',
				'src/routes/cloud/[service]/+page.svelte .foot',
				'src/routes/series/[id]/move/+page.svelte .confirm'
			])
		);
	});

	it('sits on the save band’s stack, but for the two allowed', () => {
		// Joined into one string, so the failure prints each footer whole.
		expect(
			footers
				.filter((f) => !readsBand(f) && !allowed(f))
				.map(say)
				.join('\n'),
			'a sticky footer whose bottom does not read --save-band-h: write var(--save-band-h, 0px), or add it to ALLOWED with doc/WAITING.md’s reason'
		).toBe('');
	});

	it.each(ALLOWED)('allowed: $file $selector is still a footer at the foot', (entry) => {
		const at = footers.filter(
			(f) => f.file === entry.file && f.selector === entry.selector && !readsBand(f)
		);
		expect(
			at.map(say),
			`ALLOWED's ${entry.file} '${entry.selector}' matches no sticky footer off the band: its rule was renamed, moved or fixed, so take it off ALLOWED (and doc/WAITING.md's exemption)`
		).not.toEqual([]);
	});
});

describe('the walk over a stylesheet', () => {
	const style = (css: string) => `<div></div>\n<style>\n${css}\n</style>\n`;

	it('finds a plain footer, one in @media, one in @supports and a nested one', () => {
		const found = footersIn({
			'a.svelte': style('.a { position: sticky; bottom: 0; }'),
			'b.svelte': style('@media (max-width: 600px) { .b { position: sticky; bottom: 0; } }'),
			'c.svelte': style(
				'@supports (position: sticky) { @media (pointer: none) { .c { position: sticky; bottom: 8px; } } }'
			),
			'd.svelte': style('.d { .foot { position: sticky; bottom: 0; } }')
		});
		expect(found.map((f) => [f.file, f.selector, f.at, f.value])).toEqual([
			['a.svelte', '.a', [], '0'],
			['b.svelte', '.b', ['@media (max-width: 600px)'], '0'],
			['c.svelte', '.c', ['@supports (position: sticky)', '@media (pointer: none)'], '8px'],
			['d.svelte', '.d .foot', [], '0']
		]);
	});

	it('joins a footer split over two rules of one selector', () => {
		const found = footersIn({
			'a.svelte': style(
				'.foot { position: sticky; bottom: var(--save-band-h, 0px); }\n@media (max-width: 600px) { .foot { bottom: 0; } }'
			)
		});
		expect(found.map((f) => [f.value, readsBand(f)])).toEqual([
			['var(--save-band-h, 0px)', true],
			['0', false]
		]);
	});

	it('leaves out a fixed rule of the same selector, a header and a bottom of auto', () => {
		const found = footersIn({
			'a.svelte': style(
				'@media (min-width: 1024px) { .open { position: sticky; top: 0; } }\n@media (max-width: 1023px) { .open { position: fixed; inset: 0; } }'
			),
			'b.svelte': style('.head { position: sticky; top: 0; }'),
			'c.svelte': style('.foot { position: sticky; bottom: auto; }'),
			'd.svelte': style('.plain { bottom: 0; }')
		});
		expect(found).toEqual([]);
	});

	it.each([
		['bottom: 0', '0'],
		['bottom: 0 !important', '0'],
		['inset-block-end: 4px', '4px'],
		['inset: 0', '0'],
		['inset: 0 auto', '0'],
		['inset: auto 0 calc(1px + var(--save-band-h, 0px))', 'calc(1px + var(--save-band-h, 0px))'],
		['inset: auto auto 2px auto', '2px'],
		['inset-block: auto 3px', '3px'],
		['inset-block: 5px', '5px']
	])('reads the bottom of %s', (decl, value) => {
		const found = footersIn({ 'a.svelte': style(`.f { position: sticky; ${decl}; }`) });
		expect(found.map((f) => f.value)).toEqual([value]);
	});

	it('reads a top-only inset as no bottom', () => {
		expect(
			footersIn({ 'a.svelte': style('.f { position: sticky; inset: 0 auto auto; }') })
		).toEqual([]);
	});

	it('takes a band reader as on the stack, whatever it adds to it', () => {
		const found = footersIn({
			'a.svelte': style('.f { position: sticky; bottom: calc(64px + var(--save-band-h, 0px)); }')
		});
		expect(found.map(readsBand)).toEqual([true]);
	});

	it('reads a component with no stylesheet as nothing', () => {
		expect(rulesOf('a.svelte', '<p>no style</p>')).toEqual([]);
	});
});
