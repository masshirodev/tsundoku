/**
 * What the self-hosted service worker answers itself, out of `page.route`'s
 * sight (doc/TESTING.md, "The service worker is allowed everywhere it isn't
 * in the way…"), as URLs a stub can be tried against. `tests/worker-stubs.spec.ts`
 * holds every e2e stub that reaches one of them to a `serviceWorkers: 'block'`.
 *
 * Each entry is keyed by the test the `fetch` handler in `src/service-worker.ts`
 * makes on `path`, as written there: the spec parses the handler, fails on a
 * test with no entry here and on an entry whose test is gone, and runs each
 * test (a regex literal is taken from the handler, never retyped) on its own
 * samples, so the table cannot drift from the worker either way. Only the
 * branches with no `web &&` guard are here: the web edition's are never run by
 * `tests/*.e2e.ts`. Only a GET to the worker's own origin reaches any of them.
 *
 * Navigations are answered too (network first), and no URL tells one: a stub
 * on `/links/season` cannot say whether the page navigates there or fetches
 * it, so the spec does not claim to check them.
 */

import { existsSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';

/** The origin every sample is on; the worker answers only its own. */
export const SAMPLE_ORIGIN = 'http://localhost:1';

const at = (path: string) => `${SAMPLE_ORIGIN}${path}`;

/** Every file under `static/`, as the path it is served on. */
export const staticFiles = (dir = 'static'): string[] =>
	existsSync(dir)
		? readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
				e.isDirectory()
					? staticFiles(join(dir, e.name))
					: [`/${relative('static', join(dir, e.name)).split('\\').join('/')}`]
			)
		: [];

export type WorkerPath = {
	/** The handler's test on `path`, as written in `src/service-worker.ts`. */
	test: string;
	/** What it answers, in doc/TESTING.md's words: the doc's bullet names each. */
	doc: string;
	/** Whole URLs, with and without a query, as a page asks for them. */
	samples: string[];
};

export const WORKER_PATHS: WorkerPath[] = [
	{
		test: 'ASSETS.has(path)',
		doc: 'the static files',
		// Every one, read when the table loads: a stub on any of them is a stub
		// on the worker, and a hand-picked few let the rest through.
		samples: staticFiles()
			.filter((f) => !f.startsWith('/dict/'))
			.map(at)
	},
	{
		test: 'path.startsWith(IMMUTABLE)',
		doc: '`/_app/immutable/`',
		// One per folder a build writes there (read from `build/client/_app/
		// immutable/`: assets, chunks, entry, nodes; no workers), and one per
		// kind of file in it: a stub only counts when it hits a sample.
		samples: [
			at('/_app/immutable/chunks/B1a2c3D4.js'),
			at('/_app/immutable/entry/app.abc123.js'),
			at('/_app/immutable/entry/start.abc123.js'),
			at('/_app/immutable/nodes/0.abc123.js'),
			at('/_app/immutable/nodes/12.abc123.js'),
			at('/_app/immutable/assets/0.abc123.css'),
			at('/_app/immutable/assets/IBMPlexMono-Regular.abc123.woff2')
		]
	},
	{
		test: String.raw`/^\/api\/entries\/\d+\/pages\/\d+$/.test(path)`,
		doc: '`/api/entries/<id>/pages/<n>`',
		samples: [at('/api/entries/1/pages/0'), at('/api/entries/12/pages/3?w=640')]
	},
	{
		test: String.raw`/^\/api\/series\/\d+\/epub$/.test(path)`,
		doc: '`/api/series/<id>/epub`',
		samples: [at('/api/series/1/epub'), at('/api/series/1/epub?v=1700000000')]
	},
	{
		test: String.raw`/^\/api\/anime\/file\/\d+$/.test(path)`,
		doc: '`/api/anime/file/<id>`',
		samples: [at('/api/anime/file/1'), at('/api/anime/file/1?v=2')]
	},
	{
		test: String.raw`/^\/api\/anime\/(file\/\d+\/subtitle\/\d+|episode\/\d+\/videos)$/.test(path)`,
		doc: '`/api/anime/episode/<id>/videos`',
		samples: [
			at('/api/anime/file/1/subtitle/0'),
			at('/api/anime/episode/1/videos'),
			at('/api/anime/episode/1/videos?server=2')
		]
	},
	{
		test: String.raw`/^\/api\/entries\/\d+\/(pages|text)$/.test(path)`,
		doc: "a chapter's `pages` and `text`",
		samples: [at('/api/entries/1/pages'), at('/api/entries/1/text'), at('/api/entries/1/pages?v=3')]
	},
	{
		test: String.raw`/^\/read\/\d+(\/__data\.json)?$/.test(path)`,
		doc: '`/read/<id>` and its `__data.json`',
		samples: [
			at('/read/1'),
			at('/read/1?p=2'),
			at('/read/1/__data.json?x-sveltekit-invalidated=01')
		]
	},
	{
		test: "req.mode === 'navigate'",
		doc: 'every navigation',
		samples: []
	},
	{
		test: "path.endsWith('/__data.json')",
		doc: 'every `__data.json`',
		samples: [
			at('/__data.json'),
			at('/__data.json?x-sveltekit-invalidated=01'),
			at('/series/1/__data.json'),
			at('/series/1/__data.json?x-sveltekit-invalidated=001')
		]
	}
];

/**
 * What the worker leaves to the network (doc/TESTING.md, "What it leaves to
 * the network"), where a stub always sees the request: no entry may answer
 * one, and a stub on one alone is never flagged.
 */
export const NETWORK_SAMPLES: string[] = [
	at('/_app/version.json'),
	at('/api/library'),
	at('/api/command'),
	at('/api/series/1'),
	at('/api/entries/1'),
	at('/api/anime/episode/1'),
	at('/links/season'),
	at('/settings/tv'),
	at('/series/volume-cover/1'),
	'http://elsewhere.test/api/entries/1/pages/0',
	'https://graphql.anilist.co/'
];
