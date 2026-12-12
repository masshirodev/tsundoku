/**
 * The library file's reader, in a worker of a real browser, for
 * web/tests/library-file.e2e.ts: bundled there as web/adapter.js bundles the
 * server, with web/node-stubs.js and web/sqlite.js. It opens the file it is
 * given into a database in the browser's own storage, as the web edition's
 * library is, and answers with that library saved again.
 */
import '../process.js';
import type NodeDatabase from 'better-sqlite3';

/** Loaded once `process` is there: a bundler runs a shared chunk before this file's own imports. */
async function code() {
	const [sqlite, fs, container, read, dirs, db, fill, roots, write] = await Promise.all([
		import('../sqlite.js'),
		import('node:fs'),
		import('../../src/lib/library-file/container.ts'),
		import('../../src/lib/library-file/read.ts'),
		import('../../src/lib/server/data-dirs.ts'),
		import('../../src/lib/server/db.ts'),
		import('../../src/lib/server/library-file/fill.ts'),
		import('../../src/lib/server/library-file/roots.ts'),
		import('../../src/lib/server/library-file/write.ts')
	]);
	return { ...fs, ...container, ...read, ...dirs, ...db, ...fill, ...roots, ...write, ...sqlite };
}

export type Asked = { file: Blob; password: string | null; by: never };

const post = (message: unknown) => (self as unknown as Worker).postMessage(message);

self.onmessage = async ({ data }: MessageEvent<Asked>) => {
	try {
		const {
			ready,
			default: Database,
			mkdirSync,
			writeFileSync,
			fromBlob,
			openLibraryFile,
			highlightsArea,
			climb,
			fillLibrary,
			rootsUnder,
			saveLibrary
		} = await code();
		await ready();
		const started = performance.now();
		const library = await openLibraryFile(fromBlob(data.file), { password: data.password });
		const { manifest, counts } = await library.checked();
		const checked = performance.now();
		const db = new Database('/opened.sqlite') as unknown as NodeDatabase.Database;
		db.pragma('foreign_keys = ON');
		climb(db);
		const area = highlightsArea({ HIGHLIGHTS_DIR: '/opened/highlights' });
		for (const dir of [area.pages, area.clips, area.stills]) mkdirSync(dir, { recursive: true });
		await fillLibrary(db, library, {
			rootFor: rootsUnder('/opened/library'),
			pictures: ({ highlight, what, type }) => {
				const path = `${what === 'still' ? 'stills' : type === 'mkv' ? 'clips' : 'pages'}/${highlight}.${type}`;
				const parts: BlobPart[] = [];
				return {
					write: (bytes) => void parts.push(bytes.slice()),
					async end() {
						writeFileSync(
							`${area.root}/${path}`,
							new Uint8Array(await new Blob(parts).arrayBuffer())
						);
						return path;
					},
					abort: () => {}
				};
			}
		});
		const filled = performance.now();
		const saved = await new Response(
			saveLibrary(db, { mode: 'all', pictures: true, area, by: data.by })
		).blob();
		post({
			manifest,
			counts,
			saved,
			series: db.prepare('SELECT COUNT(*) FROM series').pluck().get(),
			ms: {
				check: checked - started,
				fill: filled - checked,
				save: performance.now() - filled
			}
		});
	} catch (e) {
		if (e instanceof Error && 'refusal' in e) post({ refusal: e.refusal });
		else post({ error: String((e as Error)?.stack ?? e) });
	}
};
