import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
	batchPacks,
	DEFAULT_PACK,
	packById,
	serverPacks,
	type ServerPack
} from '$lib/server/languages';
import { define as defineEn, setPackPath } from '$lib/server/languages/en';
import { define as defineJa, dictionaryAvailable } from '$lib/server/languages/ja/dict';
import { JA_OCR } from '$lib/server/languages/ja/ocr';
import { getDb } from '$lib/server/db';
import { seedSample } from '$lib/server/fixtures';
import { ocrQueue, setSeriesOcr, type OcrPack, type PageBlocks } from '$lib/server/ocr/queue';
import { ocrPackOf, readerOcr, seriesOcrPlace } from '$lib/server/ocr/packs';
import { runTimer } from '$lib/server/ocr/timer';
import { packs } from '$lib/languages';
import { ocrLines, readerPackId } from '$lib/ocr/place';
import type { PackId } from '$lib/languages/types';
import { GET } from '../src/routes/api/define/+server';
import { writeEnglishPack } from './helpers/en-pack';

// getDb() and the scratch folder are read at first use, after these.
process.env.DATABASE_PATH = ':memory:';
// The folder is this file's alone, wherever TMPDIR puts it, and it goes with the file.
const work = mkdtempSync(join(tmpdir(), 'tsundoku-packs-ocr-'));
process.env.OCR_SCRATCH = join(work, 'scratch');
afterAll(() => rmSync(work, { recursive: true, force: true }));

/**
 * The language packs' contract on the workstation (doc/LANGUAGES.md): the
 * registry, `GET /api/define` dispatching through it, and the default an older
 * reader that names no pack still gets.
 */

// os.tmpdir() is RAM on the workstation, so the fixture is removed below.
let dir = '';
beforeAll(() => {
	dir = mkdtempSync(join(tmpdir(), 'tsundoku-packs-'));
	const pack = join(dir, 'en-wiktionary.db');
	writeEnglishPack(pack);
	setPackPath(pack);
});
afterAll(() => {
	setPackPath(join(tmpdir(), 'no-such-pack.db'));
	rmSync(dir, { recursive: true, force: true });
});

async function ask(query: string) {
	const res = GET({
		url: new URL(`http://localhost/api/define?${query}`)
	} as unknown as Parameters<typeof GET>[0]) as Response;
	return {
		body: (await res.json()) as { entries: unknown[]; available: boolean },
		cache: res.headers.get('cache-control')
	};
}

describe('the workstation registry', () => {
	it('has every pack the device has, Japanese first', () => {
		expect(serverPacks.map((p) => p.id)).toEqual(['ja', 'en']);
		expect(DEFAULT_PACK.id).toBe('ja');
	});

	it('answers a name it has, and the default for none or a name it does not have', () => {
		expect(packById('en').id).toBe('en');
		expect(packById('ja').id).toBe('ja');
		expect(packById(null).id).toBe('ja');
		expect(packById('').id).toBe('ja');
		expect(packById('xx').id).toBe('ja');
	});
});

describe('GET /api/define through the registry', () => {
	// A query both packs could read: Japanese reads `lemma`, English `surface`.
	// The two answers differ (the English fixture has "give"; JMdict, if it is
	// built here, has nothing under the romaji), so an answer says who gave it.
	const both = 'lemma=give&surface=give&after=%20up';

	it('sends ?pack=en to English', async () => {
		const { body, cache } = await ask(`pack=en&${both}`);
		expect(body.entries).toEqual(defineEn({ surface: 'give', after: ' up' }));
		expect(body.entries.length).toBeGreaterThan(0);
		expect(body.available).toBe(true);
		expect(cache).toBe('private, max-age=86400');
	});

	it('answers Japanese when no pack is named, as an older reader asks', async () => {
		const { body, cache } = await ask(both);
		expect(body.entries).toEqual(defineJa({ lemma: 'give', surface: 'give' }));
		expect(body.entries).not.toEqual(defineEn({ surface: 'give', after: ' up' }));
		expect(body.available).toBe(dictionaryAvailable());
		expect(cache).toBe('private, max-age=86400');
	});

	it('answers a pack it does not have as it answers none', async () => {
		expect(await ask(`pack=xx&${both}`)).toEqual(await ask(both));
		expect(await ask(`pack=&${both}`)).toEqual(await ask(both));
	});

	it('answers a Japanese word with its entries', async () => {
		const { body } = await ask('pack=ja&lemma=%E7%8C%AB&surface=%E7%8C%AB');
		expect(body.entries).toEqual(defineJa({ lemma: '猫', surface: '猫' }));
		if (dictionaryAvailable()) expect(body.entries.length).toBeGreaterThan(0);
	});

	it('leaves an empty Japanese ask uncached, and an empty English one cached', async () => {
		expect(await ask('pack=ja&surface=x')).toEqual({
			body: { entries: [], available: dictionaryAvailable() },
			cache: null
		});
		expect(await ask('surface=x')).toEqual({
			body: { entries: [], available: dictionaryAvailable() },
			cache: null
		});
		expect(await ask('pack=en&after=x')).toEqual({
			body: { entries: [], available: true },
			cache: 'private, max-age=86400'
		});
	});
});

describe('the OCR half of the contract', () => {
	it('has Japanese read in batches and English with none, on both halves', () => {
		expect(serverPacks.map((p) => [p.id, p.ocr?.mode ?? null])).toEqual([
			['ja', 'batch'],
			['en', null]
		]);
		for (const p of serverPacks) expect(packs[p.id].ocr, p.id).toBe(p.ocr?.mode ?? null);
		// The timer's question: only Japanese, and it yields to nothing.
		expect(batchPacks().map((p) => p.id)).toEqual(['ja']);
		expect(batchPacks()[0].yieldsTo).toEqual([]);
		expect(batchPacks()[0].ocr).toBe(JA_OCR.ocr);
		expect(JA_OCR.ocr.language).toBe('japanese');
	});

	it('has Japanese mined and English not, on both halves', () => {
		expect(serverPacks.map((p) => [p.id, p.mining])).toEqual([
			['ja', true],
			['en', false]
		]);
		for (const p of serverPacks) expect(packs[p.id].mining, p.id).toBe(p.mining);
	});
});

/**
 * A second batch pack, which tsundoku does not have, to hold what the shared
 * code does with more than one: it reads the series `take` names, and its
 * runner reads one block on every page of every chapter folder it is given,
 * as mokuro's stand-in does in tests/ocr-db.spec.ts.
 */
function fakePack(id: string, take: (alias: string) => string) {
	const runs: string[][] = [];
	const pack: ServerPack = {
		id: id as PackId,
		available: () => true,
		define: () => [],
		mining: false,
		ocr: {
			mode: 'batch',
			language: `language-${id}`,
			runner: `runner-${id}`,
			matches: take,
			read: async (batch) => {
				const out = new Map<number, PageBlocks[]>();
				const folders = readdirSync(batch);
				runs.push(folders);
				for (const f of folders)
					out.set(
						Number(f),
						readdirSync(join(batch, f)).map((_, page) => ({
							page,
							blocks: [{ box: [0.1, 0.1, 0.2, 0.2], vertical: false, lines: [id] }]
						}))
					);
				return out;
			}
		}
	};
	return { pack, runs };
}

describe('OCR with more than one pack', () => {
	const db = getDb();
	seedSample(db, Date.UTC(2026, 8, 24));
	// Two manga with chapters, none of them read, that no pack reads yet.
	const [a, b] = (
		db
			.prepare(
				`SELECT s.id FROM series s WHERE s.kind = 'manga'
				AND EXISTS (SELECT 1 FROM entries e WHERE e.series_id = s.id AND e.available = 1)
				AND NOT EXISTS (SELECT 1 FROM entries e WHERE e.series_id = s.id AND e.ocr_at IS NOT NULL)
				ORDER BY s.id`
			)
			.all() as { id: number }[]
	)
		.map((r) => r.id)
		.filter((id) => ocrPackOf(id) === null);
	const tagJapanese = (id: number) => {
		db.prepare(
			`INSERT OR IGNORE INTO tags (namespace, value) VALUES ('language', 'japanese')`
		).run();
		db.prepare(
			`INSERT OR IGNORE INTO series_tags (series_id, tag_id)
			SELECT ?, id FROM tags WHERE namespace = 'language' AND value = 'japanese'`
		).run(id);
	};
	const only = (id: number) => (s: string) => `${s}.id = ${id}`;
	/** The series' chapters waiting for the pack: what a run of it should read. */
	const waiting = (pack: OcrPack, id: number) =>
		ocrQueue(pack, 1_000_000).filter((j) => j.seriesId === id).length;

	it('gives a series to the first pack in the registry whose rule takes it', () => {
		expect([typeof a, typeof b]).toEqual(['number', 'number']);
		const japanese = batchPacks()[0];
		const x = fakePack('xx', (s) => `${s}.id IN (${a}, ${b})`);
		// After Japanese: a Japanese series stays Japanese's, the other is the second pack's.
		tagJapanese(a);
		const after = batchPacks([...serverPacks, x.pack]);
		expect(ocrPackOf(a, after)?.id).toBe('ja');
		expect(ocrPackOf(b, after)?.id).toBe('xx');
		expect(ocrQueue(after[1], 1_000_000).some((j) => j.seriesId === a)).toBe(false);
		expect(ocrQueue(after[1], 1_000_000).some((j) => j.seriesId === b)).toBe(true);
		// Before Japanese: both are the second pack's, and Japanese queues neither.
		const before = batchPacks([x.pack, ...serverPacks]);
		expect(ocrPackOf(a, before)?.id).toBe('xx');
		expect(ocrQueue(before[1], 1_000_000).some((j) => j.seriesId === a)).toBe(false);
		// The registry as it is: Japanese reads the tagged one, no pack the other.
		expect(ocrPackOf(a)?.id).toBe(japanese.id);
		expect(ocrPackOf(b)).toBeNull();
	});

	it('tells the reader which pack reads a series, or none', () => {
		expect(readerOcr(a)).toEqual({ pack: 'ja', done: 0, total: waiting(JA_OCR, a) });
		expect(readerOcr(a).total).toBeGreaterThan(0);
		// An English manga: English has no OCR, so no pack reads its pages.
		db.prepare(
			`INSERT OR IGNORE INTO tags (namespace, value) VALUES ('language', 'english')`
		).run();
		db.prepare(
			`INSERT OR IGNORE INTO series_tags (series_id, tag_id)
			SELECT ?, id FROM tags WHERE namespace = 'language' AND value = 'english'`
		).run(b);
		expect(readerOcr(b)).toEqual({ pack: null, done: 0, total: 0 });
		// The series screen still offers Japanese's OCR on it, in Japanese's words.
		expect(seriesOcrPlace(b)).toMatchObject({ reads: false, language: 'japanese' });
	});

	it('switches a pack on and off for a series, and back to its rule', () => {
		const row = () =>
			db.prepare(`SELECT ocr FROM series_ocr WHERE series_id = ? AND pack = 'ja'`).get(b);
		setSeriesOcr(JA_OCR, b, true);
		expect(row()).toEqual({ ocr: 1 });
		expect(readerOcr(b).pack).toBe('ja');
		setSeriesOcr(JA_OCR, b, false);
		expect(row()).toEqual({ ocr: 0 });
		expect(readerOcr(b).pack).toBeNull();
		setSeriesOcr(JA_OCR, b, null);
		expect(row()).toBeUndefined();
		// A series that is gone has nothing to switch, and the call does not throw.
		expect(() => setSeriesOcr(JA_OCR, 9_999_999, true)).not.toThrow();
		expect(
			db.prepare(`SELECT COUNT(*) AS n FROM series_ocr WHERE series_id = 9999999`).get()
		).toEqual({ n: 0 });
	});

	it('runs nothing with no batch pack', async () => {
		const lines: string[] = [];
		expect(await runTimer([], { limit: 10, budgetMs: 60_000, log: (l) => lines.push(l) })).toEqual({
			chapters: 0,
			blocks: 0,
			failed: 0
		});
		expect(lines).toEqual([]);
	});

	it('runs one pack until nothing of it waits', async () => {
		const x = fakePack('xx', only(a));
		const [pack] = batchPacks([x.pack]);
		const total = waiting(pack, a);
		expect(total).toBeGreaterThan(2);
		const r = await runTimer([pack], { limit: 2, budgetMs: 60_000 });
		expect(r).toMatchObject({ chapters: total, failed: 0 });
		// Two chapters a run, and a last run that found nothing waiting.
		expect(x.runs.map((r) => r.length)).toEqual(
			Array.from({ length: Math.ceil(total / 2) }, (_, i) => Math.min(2, total - i * 2))
		);
		expect(ocrQueue(pack, 1_000_000)).toEqual([]);
		expect(readdirSync(join(work, 'scratch')).filter((f) => f.startsWith('batch-'))).toEqual([]);
	}, 30_000);

	it('runs two packs in the registry’s order, and stops both when the time is up', async () => {
		// Whatever the first pack read is read: put it back to unread for the second case.
		db.prepare(`UPDATE entries SET ocr_at = NULL WHERE series_id IN (?, ?)`).run(a, b);
		const order: string[] = [];
		const first = fakePack('x1', only(a));
		const second = fakePack('x2', only(b));
		const [p1, p2] = batchPacks([first.pack, second.pack]).map((p): OcrPack => ({
			...p,
			ocr: { ...p.ocr, read: (batch) => (order.push(p.id), p.ocr.read(batch)) }
		}));
		const expected = waiting(p1, a) + waiting(p2, b);
		expect(waiting(p1, a)).toBeGreaterThan(0);
		expect(waiting(p2, b)).toBeGreaterThan(0);
		const r = await runTimer([p1, p2], { limit: 100_000, budgetMs: 60_000 });
		expect(r.chapters).toBe(expected);
		expect(order).toEqual(['x1', 'x2']);

		// Over budget after the first batch: the second pack waits for the next run.
		db.prepare(`UPDATE entries SET ocr_at = NULL WHERE series_id IN (?, ?)`).run(a, b);
		order.length = 0;
		let now = 0;
		const late = await runTimer([p1, p2], {
			limit: 1,
			budgetMs: 10,
			clock: () => (now += 20)
		});
		expect(late.chapters).toBe(1);
		expect(order).toEqual(['x1']);
	}, 30_000);
});

describe("the image reader's pack", () => {
	it('is the page’s own, or Japanese for a copy kept before the setting was per pack', () => {
		// A kept /read/<id>/__data.json from before migration 83 says `japanese`.
		expect(readerPackId({ japanese: true, done: 1, total: 2 })).toBe('ja');
		expect(readerPackId({ japanese: false, done: 0, total: 0 })).toBeNull();
		expect(readerPackId({ pack: 'ja', done: 1, total: 2 })).toBe('ja');
		expect(readerPackId({ pack: null, done: 0, total: 0 })).toBeNull();
	});
});

describe("the series screen's OCR row", () => {
	const at = { done: 3, total: 5, ahead: null, next: null, failed: 0, running: false, notText: 0 };
	it('reads a copy kept before the setting was per pack as Japanese’s', () => {
		// A kept /series/<id>/__data.json from before migration 83: `japanese`, no `language`.
		expect(ocrLines({ ...at, japanese: true }).a).toBe('3 OF 5 CHAPTERS');
		expect(ocrLines({ ...at, japanese: false })).toMatchObject({
			a: 'NOT DETECTED AS JAPANESE',
			offer: true
		});
		// Today's answer wins over an old field, were both ever there.
		expect(ocrLines({ ...at, reads: true, language: 'japanese', japanese: false }).offer).toBe(
			false
		);
	});
});
