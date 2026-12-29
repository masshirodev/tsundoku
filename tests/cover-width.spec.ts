import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';
import Cover from '../src/lib/components/content/Cover.svelte';
import { coverPlaceholder } from '../src/lib/library/cover';

/**
 * Every box between the library tile's button and its cover says its width
 * (doc/COVERS.md, "On older browsers"). Chromium 131 and before give one that
 * is only stretched no size, and the cover goes with it. Read from the source,
 * since the Chromium the e2e suite runs draws the tile either way.
 */
const rulesOf = (file: string) => {
	const source = readFileSync(
		new URL(`../src/lib/components/content/${file}`, import.meta.url),
		'utf8'
	);
	const css = source
		.slice(source.indexOf('<style>') + '<style>'.length)
		.replace(/\/\*[\s\S]*?\*\//g, '');
	return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selectors, body]) => ({
		selectors: selectors.split(',').map((s) => s.trim()),
		body
	}));
};

describe('a cover on an older browser', () => {
	it.each([
		['Cover.svelte', '.cover'],
		['CoverTile.svelte', '.stk'],
		['CoverTile.svelte', '.face'],
		['CoverTile.svelte', '.stk.grouped'],
		['CoverTile.svelte', '.stk.grouped > .s1'],
		['CoverTile.svelte', '.stk.grouped > .s2'],
		['WorkTile.svelte', '.frames']
	])('%s says the width of %s', (file, selector) => {
		const widths = rulesOf(file)
			.filter((r) => r.selectors.includes(selector))
			.filter((r) => /(^|[\s;])width:\s*(100%|calc\(100% - 10px\))/.test(r.body));
		expect(widths).not.toHaveLength(0);
	});
});

/**
 * A cover as the server draws it, before any script runs: its picture over
 * the stripes, or the stripes alone, or nothing behind a dashed one. Svelte
 * 5.57's server output for the shorthand `style:background` passes the
 * `$derived` itself, not its value, so the page arrives with a function's
 * text for a background and no picture until hydration.
 */
describe('a cover drawn on the server', () => {
	const styleOf = (props: Record<string, unknown>) => {
		const { body } = render(Cover, { props: { hue: 120, ...props } });
		const style = /<div class="cover[^"]*"[^>]*\sstyle="([^"]*)"/.exec(body)?.[1];
		expect(style, body).toBeDefined();
		return style!.replace(/&quot;/g, '"').replace(/&amp;/g, '&');
	};

	it('draws its picture over the stripes', () => {
		const style = styleOf({ src: '/api/covers/7.jpg', width: 96, height: 139 });
		expect(style).toContain('background: center / cover no-repeat url(/api/covers/7.jpg), ');
		expect(style).toContain(coverPlaceholder(120));
		expect(style).toContain('width: 96px');
		expect(style).toContain('height: 139px');
	});

	it('draws the stripes alone with no picture, and nothing behind a dashed one', () => {
		expect(styleOf({})).toBe(`background: ${coverPlaceholder(120)};`);
		expect(styleOf({ dashed: true })).toBe('background: transparent;');
	});

	it('every style directive under src/ names its value, as Cover now does', () => {
		const svelte = (dir: string): string[] =>
			readdirSync(dir, { withFileTypes: true }).flatMap((d) =>
				d.isDirectory()
					? svelte(join(dir, d.name))
					: d.name.endsWith('.svelte')
						? [join(dir, d.name)]
						: []
			);
		const bare = svelte(new URL('../src', import.meta.url).pathname).flatMap((file) =>
			[...readFileSync(file, 'utf8').matchAll(/\bstyle:([-a-zA-Z]+)(\|important)?(?=[\s/>])/g)].map(
				(m) => `${file.slice(file.indexOf('/src/') + 1)}: style:${m[1]}`
			)
		);
		expect(bare).toEqual([]);
	});
});
