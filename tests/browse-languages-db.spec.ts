import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

// Before anything imports db.ts: getDb() reads this once and memoises.
process.env.DATABASE_PATH = ':memory:';
process.env.ENGINE_URL = 'http://127.0.0.1:1';
process.env.ENGINE_TOKEN = 'browse-languages';
process.env.ENGINE_STORE = join(process.cwd(), 'temp', 'browse-languages-store');
mkdirSync(process.env.ENGINE_STORE, { recursive: true });

/**
 * The install's first languages, written by EXTENSIONS as well as by BROWSE
 * (doc/BROWSE.md, "Which sources"): GET STARTED's repository step lands on
 * EXTENSIONS before BROWSE was ever opened, and AVAILABLE is filtered by them,
 * so a first visit there must write them from this device's language, or a
 * Portuguese-speaking reader's first pick is English extensions only.
 *
 * The engine is never asked: nothing is installed, and an install would fetch
 * an APK, so it is stood in for as `extensions-select-db.spec.ts` does.
 */
vi.mock('$lib/server/engine/extensions', async (original) => {
	const mod = await original<typeof import('../src/lib/server/engine/extensions')>();
	return {
		...mod,
		install: async () => {
			throw new Error('no install in this spec');
		}
	};
});

const { getDb } = await import('$lib/server/db');
const extensionsPage = await import('../src/routes/browse/extensions/+page.server');

const db = getDb();

// One repository listing two manga extensions, one source each: one in
// Brazilian Portuguese, one in Japanese, so the filter can be told apart.
db.exec(
	`INSERT INTO engine_repos (id, base, name, fingerprint, added_at) VALUES (1, 'https://r/', 'Repo', 'f', 0)`
);
const listing = (pkg: string, name: string, lang: string) =>
	db.prepare(`INSERT INTO engine_listings (repo_id, pkg, listing) VALUES (1, ?, ?)`).run(
		pkg,
		JSON.stringify({
			pkg,
			name,
			kind: 'manga',
			versionCode: 1,
			versionName: '1.0',
			lib: '1.4',
			adult: false,
			apkUrl: '',
			jarUrl: null,
			iconUrl: null,
			sources: [{ id: `${pkg}-1`, name, lang, baseUrl: '' }]
		})
	);
listing('x.ptbr', 'Leitor Brasileiro', 'pt-BR');
listing('x.ja', 'Japanese Reader', 'ja');

const setting = () =>
	(
		db.prepare(`SELECT value FROM settings WHERE key = 'browse_languages'`).get() as
			{ value: string } | undefined
	)?.value ?? null;

/** EXTENSIONS' own load, at AVAILABLE, as a first visit from a device sends it. */
async function openAvailable(headers: { acceptLanguage?: string; cookie?: string } = {}) {
	const url = new URL('http://localhost/browse/extensions?tab=available');
	const request = new Request(url, {
		headers: headers.acceptLanguage ? { 'accept-language': headers.acceptLanguage } : {}
	});
	return (await extensionsPage.load({
		url,
		request,
		cookies: { get: (n: string) => (n === 'tsundoku_lang' ? headers.cookie : undefined) }
	} as never)) as unknown as {
		languages: string[];
		available: { rows: { pkg: string }[]; otherLanguages: number } | null;
	};
}

beforeEach(() => {
	// A fresh install: the languages were never chosen.
	db.prepare(`DELETE FROM settings WHERE key = 'browse_languages'`).run();
});

describe('the first languages, written by EXTENSIONS', () => {
	it('a first visit to AVAILABLE writes the device’s languages, and is filtered by them', async () => {
		expect(setting(), 'never chosen before this visit').toBeNull();
		const data = await openAvailable({ acceptLanguage: 'pt-BR,pt;q=0.9,en;q=0.8' });
		expect(setting()).toBe('pt-br,pt,en');
		expect(data.languages).toEqual(['pt-br', 'pt', 'en']);
		expect(data.available?.rows.map((r) => r.pkg)).toEqual(['x.ptbr']);
		expect(data.available?.otherLanguages, 'the Japanese one is behind the filter').toBe(1);
	});

	it('the APP LANGUAGE cookie wins over the browser’s language', async () => {
		await openAvailable({ acceptLanguage: 'ja', cookie: 'pt-BR' });
		expect(setting()).toBe('pt-br,pt,en');
	});

	it('languages already chosen are never written over', async () => {
		db.prepare(`INSERT INTO settings (key, value) VALUES ('browse_languages', 'ja')`).run();
		const data = await openAvailable({ acceptLanguage: 'pt-BR' });
		expect(setting()).toBe('ja');
		expect(data.languages).toEqual(['ja']);
		expect(data.available?.rows.map((r) => r.pkg)).toEqual(['x.ja']);
	});
});
