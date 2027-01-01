import { afterAll, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * A downloaded episode's own route, `/api/anime/file/<entry>` (doc/ANIME.md,
 * "How a video travels"), in each edition: a computer's Node stream waits for
 * its reader, so an open range runs to the end there; in a tab and on THIS
 * PHONE nothing on the way waits, so an open range gets one slice with the
 * file's true length, and the player asks again for the rest. The other
 * answers (a bounded range, a suffix, 416, the whole file, the version on
 * every answer) are the same in every edition. The file is patterned bytes
 * named `.mkv`: the route never reads it as a video.
 */
const scratch = process.env.TMPDIR ?? join(process.cwd(), 'temp');
mkdirSync(scratch, { recursive: true });
const work = mkdtempSync(join(scratch, 'anime-file-route-db-'));
// Before anything imports db.ts: getDb() reads this once and memoises.
process.env.DATABASE_PATH = ':memory:';
const library = join(work, 'library');
process.env.LIBRARY_ROOT = library;
process.env.COVER_DIR = join(work, 'covers');
process.env.TSUNDOKU_HOME = join(work, 'home');

/** The edition each case runs as. */
const on = vi.hoisted(() => ({ edition: 'self' as 'self' | 'web' | 'local' }));
vi.mock('$lib/server/edition', async (real) => ({
	...(await real<typeof import('$lib/server/edition')>()),
	edition: () => on.edition
}));

const { getDb } = await import('$lib/server/db');
const { ensureNamedRoot } = await import('$lib/server/import/write');
const { GET } = await import('../src/routes/api/anime/file/[entry]/+server');

afterAll(() => rmSync(work, { recursive: true, force: true }));

/** More than two slices, so a slice is never the whole file. */
const SIZE = 5 * 1024 * 1024;
/**
 * The slice a relayed answer holds at most: the route's own, which a
 * `+server` file may not export, as the highlights' copy route's and
 * web/engine-port.js' `VIDEO_SLICE`.
 */
const SLICE = 2 * 1024 * 1024;
/** A bounded range or a suffix longer than a slice. */
const LONG = SLICE + SLICE / 2;
const bytes = new Uint8Array(SIZE).map((_, i) => (i * 7 + (i >> 8)) & 0xff);

const db = getDb();
const root = ensureNamedRoot(db, 'Anime', join(library, 'Anime'), false);
let made = 0;
/** A downloaded episode of a series of its own, its file the patterned bytes. */
function downloaded(title: string, hidden: 0 | 1 = 0) {
	const path = join(library, 'Anime', title);
	const series = Number(
		db
			.prepare(
				`INSERT INTO series (root_id, title, kind, added_at, origin_key, hidden, source, path) VALUES (?, ?, 'anime', 0, ?, ?, 'AnimePahe', ?)`
			)
			.run(root, title, `aniyomi:7100:/harbour/${++made}`, hidden, path).lastInsertRowid
	);
	const file = `${title} S01E01.mkv`;
	mkdirSync(path, { recursive: true });
	writeFileSync(join(path, file), bytes);
	return Number(
		db
			.prepare(
				`INSERT INTO entries (series_id, position, label, title, added_at, source_url, season, episode_number, available, file) VALUES (?, 1, 'Ep. 1', '', 0, ?, 1, 1, 1, ?)`
			)
			.run(series, `/harbour/${made}/1`, file).lastInsertRowid
	);
}
const shown = downloaded('Lantern Harbour');
const secret = downloaded('A Hidden Lantern Harbour', 1);

async function get(entry: number, range?: string) {
	const url = `http://tsundoku.test/api/anime/file/${entry}`;
	try {
		return (await GET({
			params: { entry: String(entry) },
			cookies: { get: () => undefined },
			request: new Request(url, { headers: range ? { range } : {} })
		} as never)) as Response;
	} catch (e) {
		return e as { status: number; headers?: undefined };
	}
}
const body = async (r: Response) => Buffer.from(await r.arrayBuffer());
/** Byte for byte, without a 5 MB element-wise diff. */
const same = (got: Buffer, want: Uint8Array) => expect(got.equals(want)).toBe(true);

describe('the episode route', () => {
	it('answers a bounded range with its bytes, 206, in every edition', async () => {
		for (const edition of ['self', 'web', 'local'] as const) {
			on.edition = edition;
			const r = (await get(shown, 'bytes=10-19')) as Response;
			expect(r.status).toBe(206);
			expect(r.headers.get('content-range')).toBe(`bytes 10-19/${SIZE}`);
			expect(r.headers.get('content-length')).toBe('10');
			expect(r.headers.get('accept-ranges')).toBe('bytes');
			expect(r.headers.get('content-type')).toBe('video/x-matroska');
			same(await body(r), bytes.subarray(10, 20));
			// A device's version probe, one byte: bounded, so never a slice.
			const one = (await get(shown, 'bytes=0-0')) as Response;
			expect(one.headers.get('content-range')).toBe(`bytes 0-0/${SIZE}`);
			same(await body(one), bytes.subarray(0, 1));
			// Longer than a slice, and still all of what was asked.
			const long = (await get(shown, `bytes=100-${100 + LONG - 1}`)) as Response;
			expect(long.headers.get('content-range')).toBe(`bytes 100-${100 + LONG - 1}/${SIZE}`);
			expect(long.headers.get('content-length')).toBe(String(LONG));
			same(await body(long), bytes.subarray(100, 100 + LONG));
		}
	});

	it('answers a suffix range with the last bytes, a slice or not', async () => {
		for (const edition of ['self', 'web'] as const) {
			on.edition = edition;
			for (const last of [100, LONG]) {
				const r = (await get(shown, `bytes=-${last}`)) as Response;
				expect(r.status).toBe(206);
				expect(r.headers.get('content-range')).toBe(`bytes ${SIZE - last}-${SIZE - 1}/${SIZE}`);
				expect(r.headers.get('content-length')).toBe(String(last));
				same(await body(r), bytes.subarray(SIZE - last));
			}
		}
	});

	it('runs an open range to the end on a computer, whose stream waits for its reader', async () => {
		on.edition = 'self';
		for (const start of [0, 1000]) {
			const r = (await get(shown, `bytes=${start}-`)) as Response;
			expect(r.status).toBe(206);
			expect(r.headers.get('content-range')).toBe(`bytes ${start}-${SIZE - 1}/${SIZE}`);
			expect(r.headers.get('content-length')).toBe(String(SIZE - start));
			same(await body(r), bytes.subarray(start));
		}
	});

	it('answers an open range with one slice where a tab relays it, the web edition’s and THIS PHONE’s', async () => {
		on.edition = 'self';
		const whole = (await get(shown)) as Response;
		await body(whole);
		for (const edition of ['web', 'local'] as const) {
			on.edition = edition;
			// A `<video>`'s first ask, then one from where a slice ended.
			for (const start of [0, 1000]) {
				const r = (await get(shown, `bytes=${start}-`)) as Response;
				expect(r.status).toBe(206);
				// The file's true length, so the browser asks again from where the slice ended.
				expect(r.headers.get('content-range')).toBe(`bytes ${start}-${start + SLICE - 1}/${SIZE}`);
				expect(r.headers.get('content-length')).toBe(String(SLICE));
				// The version a device reads is the whole file's, on a slice too.
				expect(r.headers.get('etag')).toBe(whole.headers.get('etag'));
				expect(r.headers.get('last-modified')).toBe(whole.headers.get('last-modified'));
				same(await body(r), bytes.subarray(start, start + SLICE));
			}
			// The last slice is what is left.
			const last = (await get(shown, `bytes=${SIZE - 10}-`)) as Response;
			expect(last.headers.get('content-range')).toBe(`bytes ${SIZE - 10}-${SIZE - 1}/${SIZE}`);
			expect(last.headers.get('content-length')).toBe('10');
			same(await body(last), bytes.subarray(SIZE - 10));
		}
	});

	it('answers 416 at the size, and the whole file with no range, an empty one or several', async () => {
		for (const edition of ['self', 'web'] as const) {
			on.edition = edition;
			const past = (await get(shown, `bytes=${SIZE}-`)) as Response;
			expect(past.status).toBe(416);
			expect(past.headers.get('content-range')).toBe(`bytes */${SIZE}`);
			for (const range of [undefined, 'bytes=-', 'bytes=0-9,20-29']) {
				const whole = (await get(shown, range)) as Response;
				expect(whole.status).toBe(200);
				expect(whole.headers.get('content-length')).toBe(String(SIZE));
				expect(whole.headers.get('accept-ranges')).toBe('bytes');
				same(await body(whole), bytes);
			}
		}
	});

	it('is the same 404 with a range for a hidden series’ episode', async () => {
		on.edition = 'web';
		for (const range of [undefined, 'bytes=0-', 'bytes=0-0']) {
			expect((await get(secret, range)).status).toBe(404);
			expect((await get(99_999, range)).status).toBe(404);
		}
	});
});
