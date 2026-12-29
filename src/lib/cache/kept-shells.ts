/**
 * Which kept screens can still run, and which builds' shells must stay for
 * them (doc/OFFLINE.md, "The service worker").
 *
 * The self-hosted service worker keeps the last copy of each screen
 * (`tsundoku-screens`), and the device cache keeps a chapter's reader page
 * (`tsundoku-entries`, src/lib/cache/device.ts). Each copy is HTML that names
 * the files of the build that drew it: its stylesheets, and SvelteKit's
 * `start` and `app` entries, imported by the page's inline boot. After an
 * update those files are gone from the server, and from the cache once the
 * new worker drops the old shell; a copy served then draws, its scripts 404,
 * and SvelteKit's client stands on its bare `500 | Internal Error`.
 *
 * So which build a copy needs is read from the copy itself, not stamped on
 * it: a stamp would miss every copy already on a device. The names are
 * content-hashed, so a cache holding them runs the page whatever build wrote
 * it. A page names its entries, its stylesheets and its modulepreload tags
 * (src/hooks.server.ts moves those out of the `Link` header), and the entries
 * import the rest. A shell is not a whole build until its install ends: it is
 * filled a hundred files at a time (`precache`), and an install cut part-way
 * leaves the batches it added, which the worker still asks. So every file the
 * page names is asked for, the preloaded ones too: a shell holding the entries
 * may lack a chunk they import, and the page would draw and then fail offline.
 *
 * Pure rules on plain data: src/service-worker.ts reads the caches and acts.
 */
import { SHELL_PREFIX } from '$lib/web/builds';

/** Where a build's content-named files live. */
export const IMMUTABLE = '/_app/immutable/';

/** A shell cache, as the worker read it: its name, and whether it holds a path. */
export interface Shell {
	name: string;
	has(path: string): boolean;
}

/** A kept document: where it is kept, and the build's files it names. */
export interface Kept {
	key: string;
	chunks: string[];
}

/** A copy the worker could answer with, in the order it would try them. */
export interface Candidate {
	/** HTML, which runs the build's files. A screen's data or a page's JSON names none. */
	document: boolean;
	chunks: string[];
}

const SCRIPT = /<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi;
const LINK = /<link\b[^>]*>/gi;
const HREF = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/i;
// The quote must open the argument: a string in the page's data that says
// `import("…")` is written `import(\"…\")` inside the script. Only the double
// quote SvelteKit writes (render.js, `import(${s(…)})` with JSON's quotes): the
// data does not escape a single one, so a title saying `import('…')` would read
// as a file the screen needs, and refuse it offline.
const IMPORT = /\bimport\(\s*"([^"\\]+)"\s*\)/g;

/** Whether a kept answer is a document, by its content type. */
export const isDocument = (contentType: string | null) => /^text\/html\b/i.test(contentType ?? '');

/**
 * The build's files a kept page names: its `<link>`s outside any script
 * (stylesheets, and the modulepreload tags the hook writes into the head), and
 * the `import("…")`s inside its scripts, as paths. SvelteKit names them relative
 * to the page (`./_app/…`, `../_app/…`), so they are resolved against `url`,
 * the address the copy is answered under, as the browser will: the library's
 * copy answered under `/series/7` names `/series/_app/immutable/…`, which no
 * cache holds, and so cannot run there. Text on the page is escaped HTML, and
 * the screen's data a string in the boot, so a title that reads like a file
 * is never taken for one.
 */
export function namedChunks(html: string, url: string): string[] {
	const named = new Set<string>();
	const add = (ref: string | undefined) => {
		if (!ref || !ref.includes(IMMUTABLE.slice(1))) return;
		try {
			named.add(new URL(ref, url).pathname);
		} catch {
			// Not an address: nothing the browser would load either.
		}
	};
	const outside = html.replace(SCRIPT, (_, body: string) => {
		for (const m of body.matchAll(IMPORT)) add(m[1]);
		return '';
	});
	for (const [tag] of outside.matchAll(LINK)) {
		const href = HREF.exec(tag);
		add(href?.[1] ?? href?.[2]);
	}
	return [...named];
}

/** Whether every file a document names is at hand. A page that names none needs none. */
export const servable = (named: readonly string[], has: (path: string) => boolean) =>
	named.every(has);

/**
 * Which kept copy to answer with: the first that can run, skipping each
 * document whose files are in no cache. Data is answered as it is. `pick` is
 * null when none can (the worker's 503); `refused` lists the documents
 * skipped, by their place in `candidates`.
 */
export function pickKept(
	candidates: readonly Candidate[],
	has: (path: string) => boolean
): { pick: number | null; refused: number[] } {
	const refused: number[] = [];
	for (const [i, c] of candidates.entries()) {
		if (!c.document || servable(c.chunks, has)) return { pick: i, refused };
		refused.push(i);
	}
	return { pick: null, refused };
}

/**
 * The shells to keep, given every kept document: the worker's own (`own`, a
 * shell's cache name), and for each document that can run, the shells that
 * hold its files: one shell holding all of them where there is one (a page's
 * own build), else one per file; the own shell first, then one already kept,
 * so a file two builds share holds no other shell back. A document that cannot
 * run even with every shell kept holds none, and is listed in `unservable` by
 * its key. A shell nothing names is dropped; the worker asks again at its next
 * `activate`, so an old shell lasts until no kept document names it.
 */
export function shellsToKeep(
	documents: readonly Kept[],
	shells: readonly Shell[],
	own: string
): { keep: Set<string>; unservable: string[] } {
	const keep = new Set([own]);
	const unservable: string[] = [];
	const rank = (s: Shell) => (s.name === own ? 0 : keep.has(s.name) ? 1 : 2);
	const ordered = () => [...shells].sort((a, b) => rank(a) - rank(b));
	for (const doc of documents) {
		const whole = ordered().find((s) => doc.chunks.every((p) => s.has(p)));
		if (whole) {
			keep.add(whole.name);
			continue;
		}
		const holders: Shell[] = [];
		for (const path of doc.chunks) {
			const holder = ordered().find((s) => s.has(path));
			if (!holder) break;
			holders.push(holder);
		}
		if (holders.length < doc.chunks.length) unservable.push(doc.key);
		else for (const h of holders) keep.add(h.name);
	}
	return { keep, unservable };
}

/** Whether a cache is a build's shell. */
export const isShell = (name: string) => name.startsWith(SHELL_PREFIX);
