import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

/**
 * The lint rule that keeps a kind's English out of components
 * (eslint.config.js, doc/I18N.md, "Writing a screen's words"), run through
 * ESLint's own API with the repository's config. The project service finds
 * no file at a made-up path, and the rule reads no type, so it is off for
 * these snippets alone: the rule and its selector are the config's.
 */
const eslint = new ESLint({
	overrideConfig: {
		files: ['**/*.svelte'],
		languageOptions: { parserOptions: { projectService: false } }
	}
});

/** The rules a component's code breaks, with the line each lands on. */
async function refused(code: string): Promise<string[]> {
	const [r] = await eslint.lintText(code, { filePath: 'src/routes/x.svelte' });
	return r.messages.map((m) => `${m.ruleId ?? m.message}:${m.line}`);
}

describe('a kind’s English in a component', () => {
	it('is refused in the script, as the end page once drew its next part’s unit', async () => {
		const code = [
			'<script lang="ts">',
			"\timport { unitLabel } from '$lib/library/labels';",
			"\timport type { Kind } from '$lib/library/types';",
			'\tconst partUnit = (k: Kind) => unitLabel(k);',
			'</script>',
			'',
			"<p>{partUnit('manga')}</p>",
			''
		].join('\n');
		expect(await refused(code)).toEqual(['no-restricted-syntax:4']);
	});

	it('is refused in the markup', async () => {
		const code = [
			'<script lang="ts">',
			"\timport { kindLabel } from '$lib/library/labels';",
			'</script>',
			'',
			"<p>{kindLabel('manga')}</p>",
			''
		].join('\n');
		expect(await refused(code)).toEqual(['no-restricted-syntax:5']);
	});

	it('passes as the argument of unitWord, which says the unit in the reader’s language', async () => {
		const code = [
			'<script lang="ts">',
			"\timport { unitWord } from '$lib/i18n/kinds';",
			"\timport { unitLabel } from '$lib/library/labels';",
			'</script>',
			'',
			"<p>{unitWord(unitLabel('manga'))}</p>",
			''
		].join('\n');
		expect(await refused(code)).toEqual([]);
	});
});
