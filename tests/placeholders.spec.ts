import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * A design note left in a screen (`[CHECK] …`) is drawn to every reader, in
 * every language and edition. Read from the sources rather than from one
 * rendered page, so a note on any screen, or in any message, is found.
 */

const MARK = '[CHECK]';

const files = (dir: string, ext: RegExp): string[] =>
	readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
		const path = join(dir, e.name);
		if (e.isDirectory()) return e.name === 'paraglide' ? [] : files(path, ext);
		return ext.test(e.name) ? [relative('.', path)] : [];
	});

const holding = (list: string[]) =>
	list.filter((file) => readFileSync(file, 'utf8').includes(MARK));

describe('a design placeholder', () => {
	it('reads every screen, module and message file', () => {
		const sources = files('src', /\.(svelte|ts)$/);
		expect(sources).toContain('src/routes/import/+page.svelte');
		expect(files('messages', /\.json$/).sort()).toEqual([
			'messages/en.json',
			'messages/pt-BR.json'
		]);
	});

	it('is in no source and no message', () => {
		expect(holding(files('src', /\.(svelte|ts)$/))).toEqual([]);
		expect(holding(files('messages', /\.json$/))).toEqual([]);
	});
});
