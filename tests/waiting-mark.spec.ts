import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Index's "not stored yet", a dashed line in the accent, is written once:
 * `src/lib/styles/waiting.css` (doc/WAITING.md, "Writes that fail"). Each
 * control that draws it keeps its own selector, which knows its own `.on`,
 * and reads the tokens, so the mark is the same line everywhere and today's
 * weights and colours hold. Read from the source, as cover-width.spec does.
 */

const src = new URL('../src/', import.meta.url).pathname;
const read = (file: string) => readFileSync(join(src, file), 'utf8');
const uncommented = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');

/** A file's CSS rules: a component's `<style>`, or a stylesheet whole. */
const rulesOf = (file: string) => {
	const source = read(file);
	const css = uncommented(
		file.endsWith('.svelte') ? source.slice(source.indexOf('<style>') + '<style>'.length) : source
	);
	return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selectors, body]) => ({
		selectors: selectors.split(',').map((s) => s.replace(/\s+/g, ' ').trim()),
		declarations: body
			.split(';')
			.map((d) => d.replace(/\s+/g, ' ').trim())
			.filter(Boolean)
	}));
};

/** Every declaration of the rules naming [selector], in order. */
const declared = (file: string, selector: string) =>
	rulesOf(file)
		.filter((r) => r.selectors.includes(selector))
		.flatMap((r) => r.declarations);

// The five shapes, as each adopter draws them.
const CELL = {
	'.fav.waits': ['outline: var(--waiting-line)', 'outline-offset: var(--waiting-in-cell)'],
	// On, the cell is filled with the accent: the line takes the ink drawn on it,
	// read where the control is, since the readers pin their own `--on-accent`.
	'.fav.on.waits': ['outline-color: var(--on-accent)']
};
const BOX = {
	'.track.waits': ['border-style: var(--waiting-dash)'],
	'.track.on.waits': ['outline: var(--waiting-line)', 'outline-offset: var(--waiting-outside)']
};
const TILE = {
	'.rating-plain.unsaved': [
		'outline: var(--waiting-line)',
		'outline-offset: var(--waiting-on-tile)'
	],
	'.fav-plain.unsaved': ['outline: var(--waiting-line)', 'outline-offset: var(--waiting-on-tile)'],
	'.fav-plain.unsaved .ghost': ['color: var(--waiting-ink)']
};
const PERSON = {
	'.person.waits': [
		'text-decoration-style: var(--waiting-dash)',
		'text-decoration-color: var(--waiting-ink)'
	]
};
/** A plain line of text: the underline comes with the mark, as BookSheet's people lines take it. */
const NOTE = {
	'.note.waits': [
		'text-decoration: underline',
		'text-underline-offset: 4px',
		'text-decoration-style: var(--waiting-dash)',
		'text-decoration-color: var(--waiting-ink)'
	]
};

const ADOPTERS: Record<string, Record<string, string[]>> = {
	'routes/series/[id]/BookSheet.svelte': {
		...CELL,
		// Its people lines are plain text: the underline comes with the mark.
		'.person.waits': [
			'text-decoration: underline',
			'text-underline-offset: 4px',
			'text-decoration-style: var(--waiting-dash)',
			'text-decoration-color: var(--waiting-ink)'
		]
	},
	'routes/work/[id]/+page.svelte': CELL,
	'routes/read/[entry]/Chrome.svelte': CELL,
	'routes/read/[entry]/TextChrome.svelte': CELL,
	'routes/read/[entry]/EndPage.svelte': BOX,
	'routes/read/[entry]/TextScreen.svelte': BOX,
	// The READING sheets' SERIES DEFAULT, while a REMEMBER is not stored.
	'routes/read/[entry]/ReadingSheet.svelte': NOTE,
	'routes/read/[entry]/TextSheet.svelte': NOTE,
	'routes/series/[id]/EditSheet.svelte': {
		'.shelf.waits .box': ['border-style: var(--waiting-dash)'],
		'.shelf.waits .box.on': [
			'outline: var(--waiting-line)',
			'outline-offset: var(--waiting-outside)'
		],
		'.chip.waits': ['border-style: var(--waiting-dash)']
	},
	'routes/series/[id]/SeriesPanel.svelte': {
		'.chip.waits': ['border-style: var(--waiting-dash)'],
		...PERSON
	},
	'lib/components/content/CoverTile.svelte': {
		...TILE,
		'.rating.unsaved': ['outline: var(--waiting-line)', 'outline-offset: var(--waiting-on-tile)'],
		'.fav.unsaved': [
			'outline: var(--waiting-line)',
			'outline-offset: var(--waiting-on-tile)',
			'color: var(--waiting-ink)'
		],
		'.fav.unsaved .ghost': ['color: var(--waiting-ink)']
	},
	'lib/components/content/BookTile.svelte': TILE
};

/**
 * The marks written out by hand still, each in a file this change does not
 * reach, with what it draws: the next to read the tokens.
 */
const NEXT = [
	// A series' sheet: its FAV cell and its shelf rows, the same shapes.
	'routes/SeriesSheet.svelte',
	// The rating's span, failed or waiting.
	'lib/components/controls/RatingSlider.svelte'
];

describe('the waiting mark', () => {
	it('is one set of tokens, holding the line Index draws', () => {
		const root = rulesOf('lib/styles/waiting.css').filter((r) => r.selectors.includes(':root'));
		expect(root.flatMap((r) => r.declarations)).toEqual([
			'--waiting-ink: var(--accent)',
			'--waiting-dash: dashed',
			'--waiting-line: 1.5px dashed var(--accent)',
			'--waiting-in-cell: -5px',
			'--waiting-on-tile: -3px',
			'--waiting-outside: 2px'
		]);
	});

	it('is loaded with the rest of the tokens', () => {
		expect(read('lib/styles/index.css')).toMatch(/^@import '\.\/waiting\.css';$/m);
	});

	// A token holding `--on-accent` would carry `<html>`'s into the readers,
	// which pin their own on their root (ImageReader's `.reader`, TextReader's
	// `.text-reader`): white in the light theme where they draw graphite.
	it('names no ink that a screen sets for itself', () => {
		expect(uncommented(read('lib/styles/waiting.css'))).not.toMatch(/--on-accent|--text-/);
	});

	describe.each(Object.entries(ADOPTERS))('%s', (file, rules) => {
		it.each(Object.entries(rules))('draws %s from the tokens', (selector, expected) => {
			expect(declared(file, selector)).toEqual(expected);
		});

		it('writes no line of its own', () => {
			const style = uncommented(read(file).slice(read(file).indexOf('<style>')));
			expect(style).not.toMatch(/dashed\s+var\(--accent\)/);
		});
	});

	it('is written out by hand only where a next adopter is named', () => {
		const files = (dir: string): string[] =>
			readdirSync(join(src, dir), { withFileTypes: true }).flatMap((d) =>
				d.isDirectory()
					? files(join(dir, d.name))
					: /\.(svelte|css)$/.test(d.name)
						? [join(dir, d.name)]
						: []
			);
		const writing = files('')
			.filter((f) => f !== 'lib/styles/waiting.css')
			.filter((f) => /dashed\s+var\(--accent\)/.test(uncommented(read(f))))
			.sort();
		expect(writing).toEqual([...NEXT].sort());
	});
});
