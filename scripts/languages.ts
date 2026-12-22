/**
 * Ask a site for the language of the books that say none, by their gallery's
 * number (doc/DUPLICATE-BOOKS.md, "Asking the site"), through the engine and an
 * extension installed here. By hand only; it goes on from where it stopped.
 *
 *   yarn run languages --source <engine source id> [--limit 20]
 *
 * Logs counts only, never titles.
 */
import { fileURLToPath } from 'node:url';

try {
	process.loadEnvFile(fileURLToPath(new URL('../.env', import.meta.url)));
} catch {
	// No .env: the environment's own.
}

const value = (name: string) => {
	const i = process.argv.indexOf(name);
	return i < 0 ? undefined : process.argv[i + 1];
};
const source = value('--source');
const limit = value('--limit') === undefined ? undefined : Number(value('--limit'));
if (!source || (limit !== undefined && !(limit > 0))) {
	console.error('usage: yarn run languages --source <engine source id> [--limit 20]');
	process.exit(2);
}

const { askLanguages } = await import('../src/lib/server/gallery-language.ts');
const { callSource, sourceName } = await import('../src/lib/server/engine/backend.ts');
if (!sourceName(source)) {
	console.error(`languages: no installed extension has source ${source}`);
	process.exit(2);
}

const r = await askLanguages(
	async (gallery) => {
		try {
			return await callSource<{ title?: string; description?: string }>(
				source,
				'getDetailsManga',
				{ mangaData: { url: `/g/${gallery}/` } },
				45_000
			);
		} catch (e) {
			// An extension throws its site's 404 as "HTTP error 404"; anything else stops the run.
			if (/\bHTTP (error )?404\b/i.test((e as Error).message)) return null;
			throw e;
		}
	},
	{ pauseMs: 2_500, limit, log: (l) => console.log(l) }
);
console.log(`languages: ${r.filled} found, ${r.unsettled} not settled, ${r.left} left`);
if (r.stopped) console.error(`languages: stopped: ${r.stopped}`);
process.exit(r.stopped ? 1 : 0);
