/**
 * A library file through the web edition's stand-ins (doc/LIBRARY-FILE.md,
 * "The three editions"): both halves over web/sqlite.js and web/fs-store.js,
 * as the server worker's bundle has them, against better-sqlite3's file of
 * the same library.
 */
import type NodeDatabase from 'better-sqlite3';
import type { createFs } from '../../web/fs-store.js';
import { beforeAll, describe, expect, it, vi } from 'vitest';

// One store for both modules, as web/fs.js and web/fs-promises.js share theirs.
const store = vi.hoisted(() => ({ fs: null as ReturnType<typeof createFs> | null }));
vi.mock('better-sqlite3', () => import('../../web/sqlite.js'));
async function ours() {
	const { createFs } = await import('../../web/fs-store.js');
	const { default: Database } = await import('../../web/sqlite.js');
	store.fs ??= createFs(() => new Database(':memory:'));
	return store.fs;
}
vi.mock('node:fs', async (real) => ({ ...(await real<object>()), ...(await ours()) }));
vi.mock('node:fs/promises', async (real) => ({
	...(await real<object>()),
	...(await ours()).promises
}));

const { load, default: WebDatabase } = await import('../../web/sqlite.js');
const { default: Node } = await vi.importActual<{ default: typeof NodeDatabase }>('better-sqlite3');
await load();

const { climb } = await import('$lib/server/db');
const { highlightsArea } = await import('$lib/server/data-dirs');
const { fillLibrary } = await import('$lib/server/library-file/fill');
const { rootsUnder } = await import('$lib/server/library-file/roots');
const { pictureBytes, sampleLibrary, T0 } = await import('$lib/server/library-file/sample');
const { saveLibrary, whatGoesIn } = await import('$lib/server/library-file/write');
const { fromBlob } = await import('$lib/library-file/container');
const { openLibraryFile } = await import('$lib/library-file/read');

type Db = NodeDatabase.Database;
const area = highlightsArea({ HIGHLIGHTS_DIR: '/tsundoku/highlights' });
const by = { app: '2.1', install: 'made-up', edition: 'web', savedAt: T0 } as const;

const fresh = (kind: 'web' | 'node'): Db => {
	const db = (kind === 'web' ? new WebDatabase(':memory:') : new Node(':memory:')) as Db;
	db.pragma('foreign_keys = ON');
	climb(db);
	return db;
};
const save = async (db: Db, mode: 'shown' | 'all', password?: string) =>
	new Uint8Array(
		await new Response(
			saveLibrary(db, { mode, pictures: true, password, rounds: 1_000, area, by })
		).arrayBuffer()
	);

let web: Db;
let node: Db;
beforeAll(() => {
	store.fs!.mkdirSync('/tsundoku/highlights', { recursive: true });
	web = fresh('web');
	node = fresh('node');
	for (const db of [web, node]) sampleLibrary(db, { hidden: true, area: area.root });
});

describe('over the web edition’s stand-ins', () => {
	it('runs on them, not on Node’s', () => {
		expect(web).toBeInstanceOf(WebDatabase);
		expect([
			...(store.fs!.readFileSync('/tsundoku/highlights/pages/1.webp') as Uint8Array)
		]).toEqual([...pictureBytes(1, 3_000)]);
	});

	it.each(['shown', 'all'] as const)('writes the bytes Node writes (%s)', async (mode) => {
		const [ours, theirs] = [await save(web, mode), await save(node, mode)];
		expect(ours.length).toBeGreaterThan(10_000);
		expect(Buffer.compare(ours, theirs)).toBe(0);
		expect(whatGoesIn(web, mode)).toEqual(whatGoesIn(node, mode));
	});

	it('reads Node’s file, locked, and writes the same library again', async () => {
		const open = async (into: Db) => {
			const file = new Blob([await save(node, 'all', 'a quiet word')]);
			const library = await openLibraryFile(fromBlob(file), { password: 'a quiet word' });
			await library.checked();
			const { counts } = await fillLibrary(into, library, {
				rootFor: rootsUnder('/tsundoku/library'),
				pictures: ({ highlight, what }) => {
					const path = `pages/${what}-${highlight}.webp`;
					let held: Uint8Array = new Uint8Array(0);
					return {
						write: (b) => void (held = new Uint8Array(Buffer.concat([held, b]))),
						end: () => {
							store.fs!.writeFileSync(`${area.root}/${path}`, held);
							return path;
						},
						abort: () => {}
					};
				}
			});
			return counts;
		};
		const [a, b] = [fresh('web'), fresh('node')];
		const counts = await open(a);
		expect(counts.pictures).toBe(4);
		expect(await open(b)).toEqual(counts);
		expect(Buffer.compare(await save(a, 'all'), await save(b, 'all'))).toBe(0);
		for (const table of ['series', 'entries', 'highlights', 'settings', 'reading_events'])
			expect(a.prepare(`SELECT * FROM ${table}`).all(), table).toEqual(
				b.prepare(`SELECT * FROM ${table}`).all()
			);
	});
});
