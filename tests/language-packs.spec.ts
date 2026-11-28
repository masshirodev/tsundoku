import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_PACK, packById, serverPacks } from '$lib/server/languages';
import { define as defineEn, setPackPath } from '$lib/server/languages/en';
import { define as defineJa, dictionaryAvailable } from '$lib/server/languages/ja/dict';
import { GET } from '../src/routes/api/define/+server';
import { writeEnglishPack } from './helpers/en-pack';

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
