import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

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
