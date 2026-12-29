import { describe, expect, it } from 'vitest';
import {
	isDocument,
	isShell,
	namedChunks,
	pickKept,
	servable,
	shellsToKeep,
	type Shell
} from '../src/lib/cache/kept-shells';
import { shellName } from '../src/lib/web/builds';

/**
 * A screen kept by the service worker under one build, served after another
 * (src/lib/cache/kept-shells.ts; doc/OFFLINE.md, "The service worker"). The
 * copy is HTML naming its build's content-named files; once no cache has
 * them, it draws, its scripts 404 and SvelteKit's client stands on its bare
 * `500 | Internal Error`.
 *
 * The pages below are taken from a `yarn run build` of this repository,
 * served by `vite preview` over the seed: the library (`/`) and a reader page
 * (`/read/<id>`), whose files are named relative to the page (`./_app/…`,
 * `../_app/…`). Shortened: most stylesheets and all of the screen's data are
 * cut, and the data that stays names an invented series. Build A's file names
 * are that build's own; build B's are invented.
 */

/** A build's entries and stylesheets, and the chunks its pages preload besides the entries. */
type Build = { start: string; app: string; css: string[]; preloads: string[] };

const A: Build = {
	start: 'entry/start.CJRp4PsR.js',
	app: 'entry/app.Br-UlLbz.js',
	css: ['assets/0.DjLXoR9U.css', 'assets/4.N3hFJ8-f.css'],
	preloads: ['chunks/Dw3kR1aa.js', 'chunks/messages.Bq0Lm2xp.js', 'nodes/4.Hs7c2Qe1.js']
};
const B: Build = {
	start: 'entry/start.Dq7nW2xe.js',
	app: 'entry/app.K3vT9pLs.js',
	css: ['assets/0.Pw4cR8sz.css', 'assets/4.N3hFJ8-f.css'],
	preloads: ['chunks/Kq2mV8tn.js', 'chunks/messages.Hc4xP0re.js', 'nodes/4.Zr5wL1po.js']
};

/** A page of `build`, as `vite preview` serves it from `dir` (`.` or `..`). */
const page = (build: Build, dir: string, title = 'An Invented Series') => `<!doctype html>
<html data-theme="dark" lang="en">
	<head>
		<meta charset="utf-8" />
		<link rel="manifest" href="${dir}/manifest.webmanifest" />
		<link
			rel="icon"
			type="image/png"
			sizes="32x32"
			href="${dir}/icons/favicon-32.png"
		/>
		<script>
			(() => {
				const native = window.fetch.bind(window);
			})();
		</script>
		${build.css.map((c) => `<link href="${dir}/_app/immutable/${c}" rel="stylesheet">`).join('\n\t\t')}
	</head>
	<body data-sveltekit-preload-data="hover">
		<div style="display: contents"><a class="tile">${title}</a>
			<script>
				{
					__sveltekit_10aq1ee = {
						base: new URL("${dir}", location).pathname.slice(0, -1)
					};

					const element = document.currentScript.parentElement;

					Promise.all([
						import("${dir}/_app/immutable/${build.start}"),
						import("${dir}/_app/immutable/${build.app}")
					]).then(([kit, app]) => {
						kit.start(app, element, {
							node_ids: [0, 4],
							data: [null,{type:"data",data:{items:[{id:7,title:${JSON.stringify(title)}}]}}],
							form: null,
							error: null
						});
					});
				}
			</script>
		</div>
	</body>
</html>`;

/** Every file of `build` that a page names, as paths. */
const files = (build: Build) =>
	[...build.css, build.start, build.app].map((f) => `/_app/immutable/${f}`);

/** The chunks a page of `build` preloads besides its entries, as paths. */
const chunks = (build: Build) => build.preloads.map((f) => `/_app/immutable/${f}`);

/**
 * A page of `build` with its modulepreload tags, as src/hooks.server.ts'
 * `modulepreloadTags` writes them: one per line before `</head>`, the entries
 * again and every chunk they import.
 */
const preloaded = (build: Build, dir: string) =>
	page(build, dir).replace(
		'</head>',
		`${[build.start, build.app, ...build.preloads]
			.map((f) => `<link rel="modulepreload" href="${dir}/_app/immutable/${f}">`)
			.join('\n\t\t')}\n\t</head>`
	);

/** A shell cache holding exactly these paths: a whole build, or the batches a cut install added. */
const shell = (build: string, paths: string[]): Shell => {
	const has = new Set(paths);
	return { name: shellName(build), has: (p) => has.has(p) };
};

const HOME = 'http://tablet.test/';
const READER = 'http://tablet.test/read/42';
const SEARCH = 'http://tablet.test/search';
const SERIES = 'http://tablet.test/series/7';

describe('the files a kept document needs', () => {
	it('reads the stylesheets and the boot’s imports, resolved against where it was kept', () => {
		expect(namedChunks(page(A, '.'), HOME).sort()).toEqual(files(A).sort());
		expect(namedChunks(page(A, '..'), READER).sort()).toEqual(files(A).sort());
	});

	it('ignores a file-like string in the page’s text or in its data', () => {
		const sly = 'import("./_app/immutable/chunks/Trap.js") <link href="./_app/immutable/x.css">';
		// The page's text is escaped HTML, and its data a string inside the boot.
		const html = page(A, '.', sly).replace(
			`<a class="tile">${sly}</a>`,
			'<a class="tile">import(&quot;./_app/immutable/chunks/Trap.js&quot;) &lt;link href="./_app/immutable/x.css"&gt;</a>'
		);
		expect(html).toContain('"import(\\"./_app/immutable/chunks/Trap.js\\")');
		// And a script's own string, where markup needs no escaping, is not markup.
		const scripted = html.replace(
			'</head>',
			`<script>const tag = '<link href="./_app/immutable/chunks/InAString.css">';</script></head>`
		);
		const named = namedChunks(scripted, HOME);
		expect(named).not.toContain('/_app/immutable/chunks/Trap.js');
		expect(named).not.toContain('/_app/immutable/x.css');
		expect(named).not.toContain('/_app/immutable/chunks/InAString.css');
		expect(named.sort()).toEqual(files(A).sort());

		// The boot's data escapes double quotes but not single ones, so a title
		// or a description holding the import single-quoted sits in the script
		// as it is: it names no file.
		const single = "import('./_app/immutable/chunks/Quoted.js')";
		const described = page(A, '.', single)
			.replace(`<a class="tile">${single}</a>`, '<a class="tile">An Invented Series</a>')
			.replace(
				'title:',
				`description:${JSON.stringify(`See ${single.replace('Quoted', 'Described')}.`)},title:`
			);
		expect(described).toContain(`title:"${single}"`);
		expect(described).toContain(
			`description:"See import('./_app/immutable/chunks/Described.js').",`
		);
		expect(namedChunks(described, HOME).sort()).toEqual(files(A).sort());
	});

	it('leaves out what is not the build’s own content-named files', () => {
		const named = namedChunks(page(A, '.'), HOME);
		expect(named.some((p) => p.includes('manifest') || p.includes('favicon'))).toBe(false);
	});

	it('reads a link’s single quotes but only the double-quoted import SvelteKit writes, and skips an address that is not one, or none', () => {
		const html = `<link rel='modulepreload' href='./_app/immutable/chunks/One.js'>
			<link rel="stylesheet" href="http://[/_app/immutable/assets/Broken.css">
			<link rel="preconnect">
			<script>import("./_app/immutable/entry/start.Two.js"); import('./_app/immutable/entry/Three.js')</script>`;
		expect(namedChunks(html, HOME)).toEqual([
			'/_app/immutable/entry/start.Two.js',
			'/_app/immutable/chunks/One.js'
		]);
	});

	it('reads the modulepreload tags the hook moves into the head: the entries, the stylesheets and every preloaded chunk', () => {
		const named = namedChunks(preloaded(A, '.'), HOME);
		expect(named.sort()).toEqual([...files(A), ...chunks(A)].sort());
	});

	it('tells a build’s shell from the other caches', () => {
		expect(isShell(shellName('A'))).toBe(true);
		expect(isShell('tsundoku-screens')).toBe(false);
		expect(isShell('tsundoku-entries')).toBe(false);
	});

	it('tells a document from a screen’s data by its type', () => {
		expect(isDocument('text/html')).toBe(true);
		expect(isDocument('text/html; charset=utf-8')).toBe(true);
		expect(isDocument('application/json')).toBe(false);
		expect(isDocument(null)).toBe(false);
	});
});

describe('build B’s install cut part-way, its page kept while A’s worker is in charge', () => {
	// The worker fills B's shell a hundred files at a time (`precache` in
	// src/service-worker.ts) and keeps what it added when the install fails,
	// and A's worker kept B's page when the server answered with it.
	const shellA = shell('A', [...files(A), ...chunks(A)]);
	const partB = shell('B', files(B));
	const has = (shells: Shell[]) => (p: string) => shells.some((s) => s.has(p));

	it('a shell holding the entries and stylesheets but not one preloaded chunk does not serve the copy', () => {
		const named = namedChunks(preloaded(B, '.'), SEARCH);
		expect(named).toEqual(expect.arrayContaining(chunks(B)));
		expect(servable(named, has([shellA, partB]))).toBe(false);
		// Once the install finishes, it does.
		const wholeB = shell('B', [...files(B), ...chunks(B)]);
		expect(servable(named, has([shellA, wholeB]))).toBe(true);
	});

	it('the answer goes past it to an older copy that runs, or to nothing (the 503)', () => {
		const copyB = { document: true, chunks: namedChunks(preloaded(B, '.'), SEARCH) };
		const libraryA = { document: true, chunks: namedChunks(preloaded(A, '.'), SEARCH) };
		expect(pickKept([copyB, libraryA], has([shellA, partB]))).toEqual({ pick: 1, refused: [0] });
		expect(pickKept([copyB], has([shellA, partB]))).toEqual({ pick: null, refused: [0] });
	});
});

describe('a screen kept under build A, the worker activated as build B', () => {
	const shellA = shell('A', files(A));
	const shellB = shell('B', files(B));
	const has = (shells: Shell[]) => (p: string) => shells.some((s) => s.has(p));

	it('a document naming A’s files is not servable with A’s shell gone', () => {
		expect(servable(namedChunks(page(A, '.'), HOME), has([shellB]))).toBe(false);
		// B's own page is.
		expect(servable(namedChunks(page(B, '.'), HOME), has([shellB]))).toBe(true);
	});

	it('the answer goes past it to the library’s copy when that one is B’s', () => {
		const search = { document: true, chunks: namedChunks(page(A, '.'), SEARCH) };
		const library = { document: true, chunks: namedChunks(page(B, '.'), SEARCH) };
		expect(pickKept([search, library], has([shellB]))).toEqual({ pick: 1, refused: [0] });
	});

	it('but not under a deeper address, where its files resolve outside the build’s', () => {
		// The library's `./_app/…` answered under `/series/7` is `/series/_app/…`.
		const library = namedChunks(page(B, '.'), SERIES);
		expect(library).toContain(`/series/_app/immutable/${B.start}`);
		expect(servable(library, has([shellB]))).toBe(false);
		const series = { document: true, chunks: namedChunks(page(A, '..'), SERIES) };
		expect(pickKept([series, { document: true, chunks: library }], has([shellB]))).toEqual({
			pick: null,
			refused: [0, 1]
		});
	});

	it('and to nothing (the 503) when every copy is A’s', () => {
		const series = { document: true, chunks: namedChunks(page(A, '.'), HOME) };
		const library = { document: true, chunks: namedChunks(page(A, '.'), HOME) };
		expect(pickKept([series, library], has([shellB]))).toEqual({ pick: null, refused: [0, 1] });
		expect(pickKept([], has([shellB]))).toEqual({ pick: null, refused: [] });
	});

	it('a screen’s data names no file and is answered as it was', () => {
		const data = { document: false, chunks: [] };
		expect(pickKept([data], has([]))).toEqual({ pick: 0, refused: [] });
	});

	it('with A’s shell present, the A document is servable and A is kept for it', () => {
		const named = namedChunks(page(A, '..'), READER);
		expect(servable(named, has([shellA, shellB]))).toBe(true);
		expect(pickKept([{ document: true, chunks: named }], has([shellA, shellB]))).toEqual({
			pick: 0,
			refused: []
		});
		const { keep, unservable } = shellsToKeep(
			[{ key: READER, chunks: named }],
			[shellB, shellA],
			shellName('B')
		);
		expect(keep).toEqual(new Set([shellName('A'), shellName('B')]));
		expect(unservable).toEqual([]);
	});

	it('drops A once no kept document names it', () => {
		const { keep, unservable } = shellsToKeep(
			[{ key: HOME, chunks: namedChunks(page(B, '.'), HOME) }],
			[shellB, shellA],
			shellName('B')
		);
		expect(keep).toEqual(new Set([shellName('B')]));
		expect(unservable).toEqual([]);
		// And with nothing kept at all.
		expect(shellsToKeep([], [shellB, shellA], shellName('B')).keep).toEqual(
			new Set([shellName('B')])
		);
	});

	it('a file both builds share keeps no older shell for it', () => {
		// `assets/4.N3hFJ8-f.css` is in both builds: B's own copy answers it.
		const shared = ['/_app/immutable/assets/4.N3hFJ8-f.css'];
		const { keep } = shellsToKeep(
			[{ key: HOME, chunks: shared }],
			[shellA, shellB],
			shellName('B')
		);
		expect(keep).toEqual(new Set([shellName('B')]));
	});

	it('a file two older shells share is held by the one already kept', () => {
		// C is an older build again, holding the stylesheet A shares with it.
		const shared = '/_app/immutable/assets/4.N3hFJ8-f.css';
		const shellC = shell('C', [shared]);
		const { keep } = shellsToKeep(
			[
				{ key: READER, chunks: namedChunks(page(A, '..'), READER) },
				{ key: HOME, chunks: [shared] }
			],
			[shellC, shellA, shell('B', [])],
			shellName('B')
		);
		expect(keep).toEqual(new Set([shellName('A'), shellName('B')]));
	});

	it('a document no one shell holds runs from several, and keeps each', () => {
		// Not a page any build writes, but what `servable` answers for at a fetch,
		// where any shell answers any file: the two rules agree.
		const mixed = [`/_app/immutable/${A.start}`, `/_app/immutable/${B.app}`];
		expect(servable(mixed, has([shellA, shellB]))).toBe(true);
		const { keep, unservable } = shellsToKeep(
			[{ key: HOME, chunks: mixed }],
			[shellA, shellB],
			shellName('B')
		);
		expect(keep).toEqual(new Set([shellName('A'), shellName('B')]));
		expect(unservable).toEqual([]);
	});

	it('a document whose files are in no shell at all is unservable, and named for deletion', () => {
		// What the owner's devices hold after this update: copies kept by the
		// build before, whose shell that build's worker already deleted.
		const older = namedChunks(page(A, '..'), SERIES);
		const { keep, unservable } = shellsToKeep(
			[
				{ key: SERIES, chunks: older },
				{ key: HOME, chunks: namedChunks(page(B, '.'), HOME) }
			],
			[shellB],
			shellName('B')
		);
		expect(unservable).toEqual([SERIES]);
		expect(keep).toEqual(new Set([shellName('B')]));
	});

	it('keeps no shell for a document it could not run anyway', () => {
		// Half of A is in A's shell (a build's shell is whole, but say it were not):
		// the document cannot run, so it holds nothing back.
		const half = shell('A', files(A).slice(0, 2));
		const { keep, unservable } = shellsToKeep(
			[{ key: HOME, chunks: namedChunks(page(A, '.'), HOME) }],
			[shellB, half],
			shellName('B')
		);
		expect(unservable).toEqual([HOME]);
		expect(keep).toEqual(new Set([shellName('B')]));
	});
});

describe('the worker’s own build always stays', () => {
	it('even when its shell is not among those read', () => {
		const { keep } = shellsToKeep([], [{ name: shellName('A'), has: () => false }], shellName('B'));
		expect(keep).toEqual(new Set([shellName('B')]));
	});
});
