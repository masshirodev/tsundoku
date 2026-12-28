/**
 * Every route that takes a series, an entry or a Work by id asks one guard
 * first (src/lib/server/seen.ts; doc/LIBRARY.md, "Hidden means hidden"), so a
 * hidden id answers as a missing one. This reads `src/routes` the way
 * tests/kinds.spec.ts reads `src/`: every `+page.server.ts` and `+server.ts`
 * under a path with a `[param]` is either GUARDED, with the guard it calls, or
 * EXEMPT, with why it has nothing to guard. A route in neither table fails,
 * and so does a row whose file is gone, so the list cannot rot.
 *
 * It reads text, so it holds the shape only: what each guard does is held by
 * tests/hidden-routes-db.spec.ts, through the routes' own handlers.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROUTES = join(process.cwd(), 'src', 'routes');
const SERIES = 'seenSeriesOr404';
const ENTRY = 'seenEntryOr404';
const WORK = 'seenWorkOr404';

/**
 * A named wrapper a route may call instead of the guard, and the call that
 * makes it one. Each is checked in its own file, as the routes are.
 */
const WRAPPERS: Record<string, { file: string; calls: string }> = {
	// The series screen's actions: the guard, then the page they act on.
	target: { file: 'src/routes/series/[id]/+page.server.ts', calls: SERIES },
	// The download page's load and actions: the guard alone; the load then reads one row for its title.
	seenBook: { file: 'src/routes/read/[entry]/download/+page.server.ts', calls: ENTRY },
	// MOVE's three doors: `seriesPage`, which asks the guard's lookup first.
	movable: { file: 'src/routes/series/[id]/move/access.server.ts', calls: 'seriesPage' },
	seriesPage: { file: 'src/lib/server/series.ts', calls: 'visibleSeries' }
};

/** Path under `src/routes` → the guard (or wrapper) its source calls. */
const GUARDED: Record<string, string> = {
	'api/anime/episode/[entry]/videos/+server.ts': ENTRY,
	'api/anime/file/[entry]/+server.ts': ENTRY,
	'api/anime/file/[entry]/audio/[n]/+server.ts': ENTRY,
	'api/anime/file/[entry]/audio/[n]/[piece]/+server.ts': ENTRY,
	'api/anime/file/[entry]/subtitle/[n]/+server.ts': ENTRY,
	'api/anime/series/[id]/choice/+server.ts': SERIES,
	'api/anime/series/[id]/sizes/+server.ts': SERIES,
	'api/anime/sprite/[entry]/+server.ts': ENTRY,
	'api/anime/thumb/[entry]/+server.ts': ENTRY,
	'api/entries/[id]/cover/+server.ts': ENTRY,
	'api/entries/[id]/crops/+server.ts': ENTRY,
	'api/entries/[id]/pages/[n]/+server.ts': ENTRY,
	'api/entries/[id]/pages/[n]/thumb/+server.ts': ENTRY,
	'api/entries/[id]/pages/+server.ts': ENTRY,
	'api/entries/[id]/text/+server.ts': ENTRY,
	// Asked with reveal off whatever the cookie: a hidden series is never kept.
	'api/keep/series/[id]/+server.ts': SERIES,
	'api/series/[id]/cover/has/[key]/+server.ts': SERIES,
	'api/series/[id]/cover/pick/+server.ts': SERIES,
	'api/series/[id]/cover/picture/[name]/+server.ts': SERIES,
	'api/series/[id]/cover/+server.ts': SERIES,
	'api/series/[id]/epub/file/+server.ts': SERIES,
	'api/series/[id]/epub/files/+server.ts': SERIES,
	'api/series/[id]/epub/+server.ts': SERIES,
	'api/series/[id]/+server.ts': SERIES,
	'api/series/[id]/tags/+server.ts': SERIES,
	'api/works/[id]/cover/pick/+server.ts': WORK,
	'api/works/[id]/cover/picture/[name]/+server.ts': WORK,
	'api/works/[id]/cover/+server.ts': WORK,
	// The `[id]` is the OPDS server; CANCEL takes an entry id from the form.
	'browse/server/[id]/series/+page.server.ts': ENTRY,
	// The `[id]` is a source's manga; the library series it resolves to is guarded.
	'downloads/source/[id]/+page.server.ts': SERIES,
	'read/[entry]/download/+page.server.ts': 'seenBook',
	'read/[entry]/+page.server.ts': ENTRY,
	'series/[id]/edit/+page.server.ts': SERIES,
	'series/[id]/move/ask/+server.ts': 'movable',
	'series/[id]/move/compare/+server.ts': 'movable',
	'series/[id]/move/+page.server.ts': 'movable',
	'series/[id]/+page.server.ts': SERIES,
	'series/[id]/shows/+server.ts': SERIES,
	'series/[id]/tag-search/+server.ts': SERIES,
	'series/season-cover/[series]/[season]/+server.ts': SERIES,
	'series/volume-cover/[entry]/+server.ts': ENTRY,
	'work/[id]/addable/+server.ts': WORK,
	'work/[id]/edit/+page.server.ts': WORK,
	'work/[id]/+page.server.ts': WORK
};

/** Path under `src/routes` → why it has no series, entry or Work id to guard. */
const EXEMPT: Record<string, string> = {
	'api/anime/media/[token]/+server.ts':
		'a stream token, minted only for an episode already guarded',
	'api/anime/media/[token]/why/+server.ts': 'a stream token: why its host failed, no title',
	'api/anime/subtitle/[token]/+server.ts': 'a subtitle token, minted only for a guarded episode',
	'api/browse/check/[source]/+server.ts': 'an extension source',
	'api/browse/icon/[pkg]/+server.ts': "an extension package's icon",
	'api/browse/novel-cover/[token]/+server.ts': 'a novel source cover token, of a source listing',
	'api/downloads/engine-image/[token]/+server.ts': "an engine image token, of a source's listing",
	'api/highlights/clips/[job]/+server.ts': 'a clip job',
	'api/highlights/[id]/[file]/+server.ts':
		'a highlight: it carries its own hidden mark, kept by the triggers, and highlights.ts asks it',
	'api/highlights/[id]/mp4/+server.ts': 'a highlight, as above',
	'api/highlights/[id]/+server.ts': 'a highlight, as above',
	'api/library-file/[id]/+server.ts': "a library file save's id",
	'api/library-file/undo/[id]/+server.ts': "a library file save's id",
	'api/opds/[server]/image/+server.ts': 'an OPDS server',
	'browse/[source]/+page.server.ts': 'an extension source',
	'browse/[source]/settings/+page.server.ts': 'an extension source',
	'browse/server/[id]/+page.server.ts': 'an OPDS server',
	'downloads/source/[id]/tag-search/+server.ts':
		"a source's manga: answers a source's search address, never a library title",
	'help/[topic]/+page.server.ts': 'a help topic',
	'import/[id]/+page.server.ts': 'an import run; `visibleRow` filters what it names',
	'pair/[code]/+server.ts': 'a pairing code',
	'settings/catalogues/[service]/return/+page.server.ts': 'a catalogue service',
	'settings/catalogues/[service]/+server.ts': 'a catalogue service'
};

/** Source with comments taken out, so a call that is only mentioned is not a call. */
function code(source: string): string {
	return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
}

/** Whether `source` calls `name` outside a comment. */
function calls(source: string, name: string): boolean {
	return new RegExp(String.raw`(?<![\w$.])${name}\s*\(`).test(code(source));
}

function routeFiles(dir: string): string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) return routeFiles(path);
		return entry.name === '+page.server.ts' || entry.name === '+server.ts' ? [path] : [];
	});
}

const withParam = routeFiles(ROUTES)
	.map((f) => relative(ROUTES, f).split('\\').join('/'))
	.filter((f) => /\[[^\]]+\]/.test(f))
	.sort();

describe('what the scan sees', () => {
	it('counts a call to the guard', () => {
		expect(calls(`const s = seenSeriesOr404(params.id, reveal);`, SERIES)).toBe(true);
		expect(calls(`const { id } = seenSeriesOr404 (raw, false);`, SERIES)).toBe(true);
	});
	it('does not count a route without it, or another function that ends in its name', () => {
		expect(calls(`const s = seriesPage(Number(params.id), reveal);`, SERIES)).toBe(false);
		expect(calls(`const s = notseenSeriesOr404(params.id, reveal);`, SERIES)).toBe(false);
		expect(calls(`import { seenSeriesOr404 } from '$lib/server/seen';`, SERIES)).toBe(false);
	});
	it('does not count a call only in a comment', () => {
		expect(calls(`// seenSeriesOr404(params.id, reveal) runs first\nconst x = 1;`, SERIES)).toBe(
			false
		);
		expect(calls(`/** asks seenEntryOr404(raw, reveal) */\nexport const GET = 1;`, ENTRY)).toBe(
			false
		);
		// A URL's `//` is no comment: the call after it on the line still counts.
		expect(calls(`fetch('http://x'); seenWorkOr404(id, reveal);`, WORK)).toBe(true);
	});
});

describe('every route with an id', () => {
	it('is guarded or exempt, and no row names a file that is gone', () => {
		const listed = new Set([...Object.keys(GUARDED), ...Object.keys(EXEMPT)]);
		const unlisted = withParam.filter((f) => !listed.has(f));
		expect(unlisted, `routes with an id in neither table:\n${unlisted.join('\n')}`).toEqual([]);
		const gone = [...listed].filter((f) => !existsSync(join(ROUTES, f)));
		expect(gone, `rows whose file is gone:\n${gone.join('\n')}`).toEqual([]);
		const both = Object.keys(GUARDED).filter((f) => f in EXEMPT);
		expect(both).toEqual([]);
	});

	it('calls the guard its row names', () => {
		const missing = Object.entries(GUARDED)
			.filter(([f, guard]) => !calls(readFileSync(join(ROUTES, f), 'utf8'), guard))
			.map(([f, guard]) => `${f}: ${guard}`);
		expect(missing, `routes that do not call their guard:\n${missing.join('\n')}`).toEqual([]);
	});

	it('names only the three guards or a wrapper that calls one', () => {
		for (const guard of new Set(Object.values(GUARDED)))
			expect([SERIES, ENTRY, WORK, ...Object.keys(WRAPPERS)], guard).toContain(guard);
		for (const [name, w] of Object.entries(WRAPPERS))
			expect(calls(readFileSync(join(process.cwd(), w.file), 'utf8'), w.calls), name).toBe(true);
	});

	it('gives every exempt route its reason', () => {
		for (const [f, why] of Object.entries(EXEMPT)) expect(why.length, f).toBeGreaterThan(8);
	});
});
