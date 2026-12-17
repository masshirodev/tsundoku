import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';

// Before anything imports db.ts: getDb() reads this once and memoises.
process.env.DATABASE_PATH = ':memory:';
const store = mkdtempSync(join(tmpdir(), 'tsundoku-engine-store-'));
process.env.ENGINE_STORE = store;

const { getDb } = await import('$lib/server/db');
const ext = await import('$lib/server/engine/extensions');
const { handleOf } = await import('$lib/server/engine/client');
const { NotPublicError } = await import('$lib/server/net-guard');
const { zip } = await import('$lib/server/zip-write');
type Fetcher = import('$lib/server/engine/extensions').Fetcher;
type Loader = import('$lib/server/engine/extensions').Loader;

afterAll(() => rmSync(store, { recursive: true, force: true }));

// Two real Keiyoushi-signed APKs (tests/fixtures/apk/README.md).
const webtoons = new Uint8Array(
	readFileSync('tests/fixtures/apk/tachiyomi-all.webtoons-v1.6.2.apk')
);
const mangadex = new Uint8Array(
	readFileSync('tests/fixtures/apk/tachiyomi-all.mangadex-v1.6.0.apk')
);
const KEIYOUSHI = '9add655a78e96c4ec7a53ef89dccb557cb5d767489fac5e785d671a5a75d4da2';
const BASE = 'https://repo.example/keiyoushi/';
const PKG = 'eu.kanade.tachiyomi.extension.all.webtoons';

const listing = (code: number, apk: string) => ({
	name: 'Webtoons.com',
	packageName: PKG,
	resources: { apkUrl: `${BASE}${apk}`, iconUrl: '', jarUrl: '' },
	extensionLib: '1.6',
	versionCode: String(code),
	versionName: `1.6.${code}`,
	contentWarning: 'CONTENT_WARNING_SAFE',
	sources: [
		{
			id: '2522335540328470744',
			name: 'Webtoons.com',
			language: 'en',
			homeUrl: 'https://www.webtoons.com'
		}
	]
});

/** A fake web: the repository's files, and nothing else. */
let files: Record<string, unknown>;
const fetcher: Fetcher = async (url) => {
	const f = files[url];
	return {
		ok: f !== undefined,
		status: f === undefined ? 404 : 200,
		json: async () => f,
		bytes: async () => f as Uint8Array
	};
};
const repoJson = (fingerprint = KEIYOUSHI) => ({
	meta: { name: 'Keiyoushi', signingKeyFingerprint: fingerprint }
});
const index = (...entries: unknown[]) => ({
	name: 'Keiyoushi',
	signingKey: KEIYOUSHI,
	extensionList: { extensions: entries }
});

let loads: Uint8Array[];
const loader: Loader = async (apk) => {
	loads.push(apk);
	// Each APK reports its own version, so a swap that went wrong would show.
	const version = handleOf(apk) === handleOf(mangadex) ? '1.6.3' : '1.6.2';
	return {
		handle: handleOf(apk),
		info: {
			name: 'Webtoons.com',
			versionName: version,
			versionCode: 0,
			sources: [{ id: '2522335540328470744', name: 'Webtoons.com', lang: 'en' }]
		}
	};
};

const db = getDb();
beforeEach(() => {
	db.exec(
		`DELETE FROM engine_preferences; DELETE FROM engine_extensions; DELETE FROM engine_repos;`
	);
	loads = [];
	files = {
		[`${BASE}repo.json`]: repoJson(),
		[`${BASE}index.json`]: index(listing(2, 'webtoons.apk')),
		[`${BASE}webtoons.apk`]: webtoons,
		[`${BASE}mangadex.apk`]: mangadex
	};
});

describe('repositories', () => {
	it('answers with what an address holds before anything is added', async () => {
		const p = await ext.previewRepo(`${BASE}index.min.json`, fetcher);
		expect(p).toMatchObject({ name: 'Keiyoushi', fingerprint: KEIYOUSHI, base: BASE });
		expect(p.listings.map((l) => l.pkg)).toEqual([PKG]);
		expect(db.prepare(`SELECT COUNT(*) AS n FROM engine_repos`).get()).toEqual({ n: 0 });
	});

	it('falls back to index.min.json for an older repository', async () => {
		delete files[`${BASE}index.json`];
		files[`${BASE}index.min.json`] = [
			{
				name: 'Tachiyomi: Webtoons.com',
				pkg: PKG,
				apk: 'webtoons.apk',
				code: 2,
				version: '1.6.2',
				nsfw: 0,
				sources: []
			}
		];
		const p = await ext.previewRepo(BASE, fetcher);
		expect(p.listings[0].apkUrl).toBe(`${BASE}apk/webtoons.apk`);
	});

	it('refuses an index signed by another key than its repository', async () => {
		files[`${BASE}index.json`] = { ...index(), signingKey: 'f'.repeat(64) };
		await expect(ext.previewRepo(BASE, fetcher)).rejects.toBeInstanceOf(ext.UntrustedError);
	});

	it('adds one once, and lists it with its counts', async () => {
		await ext.addRepo(BASE, 1000, fetcher);
		const id = await ext.addRepo(`${BASE}repo.json`, 2000, fetcher);
		const [r] = ext.listRepos();
		expect(ext.listRepos()).toHaveLength(1);
		expect(r).toMatchObject({
			id,
			name: 'Keiyoushi',
			checkedAt: 2000,
			failedAt: null,
			counts: { manga: 1, anime: 0 }
		});
	});

	// Kohi-den's parked domain: the row stays, with what was installed from it.
	it('keeps a repository that stopped answering, and since when', async () => {
		const id = await ext.addRepo(BASE, 1000, fetcher);
		files = {};
		expect(await ext.refreshRepo(id, 5000, fetcher)).toBe(false);
		expect(await ext.refreshRepo(id, 9000, fetcher)).toBe(false);
		const [r] = ext.listRepos();
		expect(r).toMatchObject({ failedAt: 5000, counts: { manga: 1 } });
		expect(r.error).toMatch(/404/);
	});

	it('stops trusting a repository whose key changed', async () => {
		const id = await ext.addRepo(BASE, 1000, fetcher);
		files[`${BASE}repo.json`] = repoJson('a'.repeat(64));
		files[`${BASE}index.json`] = {
			...index(listing(2, 'webtoons.apk')),
			signingKey: 'a'.repeat(64)
		};
		expect(await ext.refreshRepo(id, 2000, fetcher)).toBe(false);
		expect(ext.listRepos()[0].error).toMatch(/signing key changed/);
	});
});

describe('installing', () => {
	it('checks the signature, keeps the APK, loads it and records its sources', async () => {
		await ext.addRepo(BASE, 1000, fetcher);
		await ext.install(PKG, 2000, fetcher, loader);

		const [i] = ext.installed();
		expect(i).toMatchObject({
			pkg: PKG,
			kind: 'manga',
			versionName: '1.6.2',
			failed: '',
			update: null
		});
		expect(i.sources).toEqual([{ id: '2522335540328470744', name: 'Webtoons.com', lang: 'en' }]);
		const e = ext.extensionFor('2522335540328470744')!;
		expect(e.handle).toBe(handleOf(webtoons));
		expect(await e.apk()).toEqual(webtoons);
		expect(existsSync(join(store, `${e.handle}.apk`))).toBe(true);
		expect(loads).toHaveLength(1);
	});

	it('installs nothing that isn’t signed by its repository', async () => {
		await ext.addRepo(BASE, 1000, fetcher);
		const forged = new Uint8Array(webtoons);
		forged[100] ^= 1;
		files[`${BASE}webtoons.apk`] = forged;

		await expect(ext.install(PKG, 2000, fetcher, loader)).rejects.toBeInstanceOf(
			ext.UntrustedError
		);
		expect(ext.installed()).toEqual([]);
		expect(loads).toEqual([]);
		expect(existsSync(join(store, `${handleOf(forged)}.apk`))).toBe(false);
	});

	// Seen with MoviesMod: the index read days before
	// named 16.4, and the repository had replaced it with 16.5 and deleted it.
	it('reads the index again when the APK it named is gone, and installs the one it names now', async () => {
		await ext.addRepo(BASE, 1000, fetcher);
		delete files[`${BASE}webtoons.apk`];
		files[`${BASE}index.json`] = index(listing(3, 'webtoons-new.apk'));
		files[`${BASE}webtoons-new.apk`] = webtoons;

		await ext.install(PKG, 2000, fetcher, loader);
		expect(ext.installed()).toHaveLength(1);
		expect(loads).toHaveLength(1);
		expect(ext.listRepos()[0]).toMatchObject({ checkedAt: 2000, failedAt: null });
	});

	it('still says which URL answered 404 when the fresh index names the same APK', async () => {
		await ext.addRepo(BASE, 1000, fetcher);
		delete files[`${BASE}webtoons.apk`];
		await expect(ext.install(PKG, 2000, fetcher, loader)).rejects.toThrow(
			`${BASE}webtoons.apk answered 404`
		);
		expect(ext.installed()).toEqual([]);
	});

	it('says so when the fresh index no longer lists the package at all', async () => {
		await ext.addRepo(BASE, 1000, fetcher);
		delete files[`${BASE}webtoons.apk`];
		files[`${BASE}index.json`] = index();
		await expect(ext.install(PKG, 2000, fetcher, loader)).rejects.toThrow(
			`No repository lists ${PKG} any more`
		);
	});

	it('keeps one that fails to load, says why, and gives it to no call', async () => {
		await ext.addRepo(BASE, 1000, fetcher);
		await ext.install(PKG, 2000, fetcher, async () => {
			throw new Error('No Injekt instance for ProtoBuf');
		});
		expect(ext.installed()[0].failed).toBe('No Injekt instance for ProtoBuf');
		expect(ext.extensionFor('2522335540328470744')).toBeNull();
	});
});

describe('a repository on the reader’s own network (doc/EXTENSION-ENGINE.md)', () => {
	/** A self-hosted repository on loopback, read through the real fetch, whose index names [apkUrl]. */
	async function ownRepo(apkUrl: (origin: string, port: number) => string) {
		const asked: string[] = [];
		let origin = '';
		let port = 0;
		const server = createServer((req, res) => {
			asked.push(req.url ?? '');
			const body: Record<string, unknown> = {
				'/repo.json': repoJson(),
				'/index.json': index({
					...listing(2, 'webtoons.apk'),
					resources: { apkUrl: apkUrl(origin, port), iconUrl: '', jarUrl: '' }
				})
			};
			if (req.url === '/webtoons.apk') return res.end(Buffer.from(webtoons));
			if (req.url && req.url in body) return res.end(JSON.stringify(body[req.url]));
			res.writeHead(404).end();
		});
		await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
		port = (server.address() as AddressInfo).port;
		origin = `http://127.0.0.1:${port}`;
		return { server, origin, asked };
	}

	it('reads the index and installs the APK it serves from the address the reader typed', async () => {
		const { server, origin, asked } = await ownRepo((o) => `${o}/webtoons.apk`);
		try {
			await ext.addRepo(`${origin}/index.json`);
			await ext.install(PKG, Date.now(), undefined, loader);
			expect(asked).toEqual(['/repo.json', '/index.json', '/webtoons.apk']);
			expect(loads).toHaveLength(1);
		} finally {
			server.close();
		}
	});

	it('refuses an APK its index names on another local address, such as a mapped IPv6 one', async () => {
		const { server, origin, asked } = await ownRepo(
			(_, port) => `http://[::ffff:127.0.0.1]:${port}/webtoons.apk`
		);
		try {
			await ext.addRepo(`${origin}/index.json`);
			await expect(ext.install(PKG, Date.now(), undefined, loader)).rejects.toBeInstanceOf(
				NotPublicError
			);
			expect(asked).not.toContain('/webtoons.apk');
			expect(loads).toEqual([]);
		} finally {
			server.close();
		}
	});
});

describe('whether it uses a WebView (migration 78; doc/BROWSE.md, "Extensions that need a WebView")', () => {
	it('takes the engine’s word at install', async () => {
		await ext.addRepo(BASE, 1000, fetcher);
		await ext.install(PKG, 2000, fetcher, async (apk) => {
			const { info } = await loader(apk);
			return { handle: handleOf(apk), info: { ...info, usesWebView: true } };
		});
		expect(ext.installed()[0].webview).toBe(true);
	});

	it('reads the APK when the engine doesn’t say: an older one, or one that refused it', async () => {
		await ext.addRepo(BASE, 1000, fetcher);
		await ext.install(PKG, 2000, fetcher, async () => {
			throw new Error('Cef was not initialized');
		});
		expect(db.prepare(`SELECT webview FROM engine_extensions`).get()).toEqual({ webview: 0 });
	});

	it('fills what was installed before tsundoku asked, from the store, once', async () => {
		await ext.addRepo(BASE, 1000, fetcher);
		await ext.install(PKG, 2000, fetcher, loader);
		// A WebView extension's APK in the store, and a row whose APK is gone.
		const apk = zip([
			{ name: 'classes.dex', data: Buffer.from('dex\n035\0Landroid/webkit/WebView;\0', 'latin1') }
		]);
		const handle = handleOf(new Uint8Array(apk));
		writeFileSync(join(store, `${handle}.apk`), apk);
		db.prepare(
			`INSERT INTO engine_extensions (pkg, name, kind, version_code, version_name, lib, handle, installed_at, updated_at)
			VALUES ('x.mkissa', 'MKissa', 'anime', 1, '16.75', '16', ?, 1, 1),
				('x.gone', 'Gone', 'anime', 1, '1', '16', ?, 1, 1)`
		).run(handle, 'f'.repeat(64));
		db.prepare(`UPDATE engine_extensions SET webview = NULL`).run();

		ext.refillWebViewFlags();
		expect(await ext.fillWebViewFlags()).toBe(2);
		expect(db.prepare(`SELECT pkg, webview FROM engine_extensions ORDER BY pkg`).all()).toEqual([
			{ pkg: PKG, webview: 0 },
			{ pkg: 'x.gone', webview: null },
			{ pkg: 'x.mkissa', webview: 1 }
		]);
		expect(ext.installed().find((e) => e.pkg === 'x.mkissa')!.webview).toBe(true);
		// Once a process: the row whose APK is gone isn't read again on every visit.
		expect(await ext.fillWebViewFlags()).toBe(0);
	});

	it('forgets it on BACK TO, whose version may differ, and reads it again', async () => {
		await ext.addRepo(BASE, 1000, fetcher);
		await ext.install(PKG, 2000, fetcher, loader);
		files[`${BASE}index.json`] = index(listing(3, 'mangadex.apk'));
		await ext.refreshRepo(1, 3000, fetcher);
		await ext.install(PKG, 4000, fetcher, loader);
		expect(ext.back(PKG, 5000)).toBe(true);
		expect(db.prepare(`SELECT webview FROM engine_extensions`).get()).toEqual({ webview: null });
		await ext.fillWebViewFlags();
		expect(db.prepare(`SELECT webview FROM engine_extensions`).get()).toEqual({ webview: 0 });
	});
});

describe('updating, and going back', () => {
	async function installThenUpdate() {
		await ext.addRepo(BASE, 1000, fetcher);
		await ext.install(PKG, 2000, fetcher, loader);
		files[`${BASE}index.json`] = index(listing(3, 'mangadex.apk'));
		await ext.refreshRepo(1, 3000, fetcher);
		expect(ext.installed()[0].update).toBe('1.6.3');
		await ext.install(PKG, 4000, fetcher, loader);
	}

	it('offers an update, and keeps the version before it a week', async () => {
		await installThenUpdate();
		const [i] = ext.installed();
		expect(i).toMatchObject({
			versionName: '1.6.3',
			update: null,
			previousVersion: '1.6.2',
			previousUntil: 4000 + ext.KEEP_PREVIOUS_MS
		});
		expect(ext.extensionFor('2522335540328470744')!.handle).toBe(handleOf(mangadex));
	});

	it('goes BACK TO it within the week', async () => {
		await installThenUpdate();
		expect(ext.back(PKG, 5000)).toBe(true);
		expect(ext.extensionFor('2522335540328470744')!.handle).toBe(handleOf(webtoons));
		// The update is now the one kept, so going back is undone the same way.
		expect(ext.installed()[0]).toMatchObject({ versionName: '1.6.2', previousVersion: '1.6.3' });
	});

	it('lets the previous version go after its week', async () => {
		await installThenUpdate();
		expect(ext.back(PKG, 4000 + ext.KEEP_PREVIOUS_MS + 1)).toBe(false);
		expect(ext.prunePrevious(4000 + ext.KEEP_PREVIOUS_MS + 1)).toBe(1);
		expect(existsSync(join(store, `${handleOf(webtoons)}.apk`))).toBe(false);
		expect(existsSync(join(store, `${handleOf(mangadex)}.apk`))).toBe(true);
	});
});

describe('two repositories listing one package', () => {
	const ONE = 'https://one.example/';
	const TWO = 'https://two.example/';
	const A = 'eu.example.extension.a';
	const at = (base: string, code: number, apk: string) => ({
		...listing(code, apk),
		name: 'Example A',
		packageName: A,
		resources: { apkUrl: `${base}${apk}`, iconUrl: '', jarUrl: '' }
	});
	const meta = (name: string) => ({ meta: { name, signingKeyFingerprint: KEIYOUSHI } });
	const lists = (base: string, ...entries: unknown[]) => {
		files[`${base}index.json`] = {
			...index(...entries),
			name: base === ONE ? 'Repo One' : 'Repo Two'
		};
	};
	const row = () =>
		db.prepare(`SELECT repo_id, version_code FROM engine_extensions WHERE pkg = ?`).get(A) as {
			repo_id: number | null;
			version_code: number;
		};
	/** Both repositories added, [A] installed from [from] at code 2. */
	async function installedFrom(from: 'one' | 'two') {
		files[`${ONE}repo.json`] = meta('Repo One');
		files[`${TWO}repo.json`] = meta('Repo Two');
		for (const base of [ONE, TWO]) {
			files[`${base}webtoons.apk`] = webtoons;
			files[`${base}mangadex.apk`] = mangadex;
		}
		lists(ONE, ...(from === 'one' ? [at(ONE, 2, 'webtoons.apk')] : []));
		lists(TWO, ...(from === 'two' ? [at(TWO, 2, 'webtoons.apk')] : []));
		const one = await ext.addRepo(ONE, 1000, fetcher);
		const two = await ext.addRepo(TWO, 1000, fetcher);
		await ext.install(A, 2000, fetcher, loader);
		expect(row()).toEqual({ repo_id: from === 'one' ? one : two, version_code: 2 });
		return { one, two };
	}

	it('offers and installs the update of the repository it came from, though a lower one lists it', async () => {
		const { one, two } = await installedFrom('two');
		// The first repository now lists it too, at the installed version.
		lists(ONE, at(ONE, 2, 'webtoons.apk'));
		lists(TWO, at(TWO, 3, 'mangadex.apk'));
		await ext.refreshRepo(one, 3000, fetcher);
		await ext.refreshRepo(two, 3000, fetcher);
		expect(ext.installed()[0].update).toBe('1.6.3');
		await ext.install(A, 4000, fetcher, loader);
		expect(row()).toEqual({ repo_id: two, version_code: 3 });
		expect(ext.extensionFor('2522335540328470744')!.handle).toBe(handleOf(mangadex));
	});

	it('never offers another repository’s newer version, even when its own stopped answering', async () => {
		const { one } = await installedFrom('one');
		lists(TWO, at(TWO, 3, 'mangadex.apk'));
		await ext.refreshRepo(2, 3000, fetcher);
		expect(ext.installed()[0].update).toBeNull();
		delete files[`${ONE}index.json`];
		expect(await ext.refreshRepo(one, 4000, fetcher)).toBe(false);
		expect(ext.listRepos().find((r) => r.id === one)!.failedAt).toBe(4000);
		expect(ext.installed()[0].update).toBeNull();
		// UPDATE pressed anyway (UPDATE ALL, a page loaded before): its own kept listing.
		await ext.install(A, 5000, fetcher, loader);
		expect(row()).toEqual({ repo_id: one, version_code: 2 });
	});

	it('asks its own repository again when the APK is gone, not the next one that lists it', async () => {
		const { one } = await installedFrom('one');
		lists(TWO, at(TWO, 3, 'mangadex.apk'));
		await ext.refreshRepo(2, 3000, fetcher);
		// Its repository deleted the APK and stopped answering: the refusal says so.
		delete files[`${ONE}webtoons.apk`];
		delete files[`${ONE}index.json`];
		await expect(ext.install(A, 4000, fetcher, loader)).rejects.toThrow(
			`${ONE}webtoons.apk answered 404`
		);
		expect(row()).toEqual({ repo_id: one, version_code: 2 });
		// It answers again, with a newer APK under a new name: that one, from there.
		lists(ONE, at(ONE, 4, 'mangadex.apk'));
		await ext.install(A, 5000, fetcher, loader);
		expect(row()).toEqual({ repo_id: one, version_code: 4 });
	});

	it('says its repository no longer lists it, when only another one does', async () => {
		const { one } = await installedFrom('one');
		lists(ONE);
		lists(TWO, at(TWO, 3, 'mangadex.apk'));
		await ext.refreshRepo(one, 3000, fetcher);
		await ext.refreshRepo(2, 3000, fetcher);
		expect(ext.installed()[0].update).toBeNull();
		await expect(ext.install(A, 4000, fetcher, loader)).rejects.toThrow(
			`Repo One no longer lists ${A}`
		);
		expect(row()).toEqual({ repo_id: one, version_code: 2 });
	});

	it('updates from any repository that lists it once its own was removed', async () => {
		const { one, two } = await installedFrom('one');
		lists(TWO, at(TWO, 3, 'mangadex.apk'));
		await ext.refreshRepo(two, 3000, fetcher);
		ext.removeRepo(one);
		expect(row().repo_id).toBeNull();
		expect(ext.installed()[0].update).toBe('1.6.3');
		await ext.install(A, 4000, fetcher, loader);
		expect(row()).toEqual({ repo_id: two, version_code: 3 });
	});
});

describe('two extensions with one source id', () => {
	const A = 'eu.example.extension.a';
	const B = 'eu.example.extension.b';
	const S = '2522335540328470744';
	const entry = (pkg: string, name: string, apk: string, ids: string[]) => ({
		...listing(2, apk),
		name,
		packageName: pkg,
		sources: ids.map((id) => ({ id, name: 'Shared', language: 'en', homeUrl: '' }))
	});
	let asked: string[];
	const counting: Fetcher = async (url, trusted) => {
		asked.push(url);
		return fetcher(url, trusted);
	};
	/** An engine that reports [ids] as the APK's sources, whatever the index said. */
	const claims =
		(name: string, ids: string[]): Loader =>
		async (apk) => {
			loads.push(apk);
			return {
				handle: handleOf(apk),
				info: {
					name,
					versionName: '1.0',
					versionCode: 0,
					sources: ids.map((id) => ({ id, name: 'Shared', lang: 'en' }))
				}
			};
		};
	const holders = () => db.prepare(`SELECT id, pkg FROM engine_sources ORDER BY id`).all();
	const pkgs = () => ext.installed().map((i) => i.pkg);
	const kept = () =>
		(
			db.prepare(`SELECT COUNT(*) AS n FROM kept_answers WHERE source_id = ?`).get(S) as {
				n: number;
			}
		).n;
	const inStore = (apk: Uint8Array) => existsSync(join(store, `${handleOf(apk)}.apk`));
	/** A and [b] listed by one repository; A installed, with an answer kept for S. */
	async function aInstalled(b = entry(B, 'Example B', 'mangadex.apk', [S])) {
		// The store outlives each case: start with neither APK in it.
		for (const apk of [webtoons, mangadex])
			rmSync(join(store, `${handleOf(apk)}.apk`), { force: true });
		files[`${BASE}index.json`] = index(entry(A, 'Example A', 'webtoons.apk', [S]), b);
		await ext.addRepo(BASE, 1000, fetcher);
		await ext.install(A, 2000, fetcher, claims('Example A', [S]));
		db.prepare(
			`INSERT INTO kept_answers (source_id, what, is_list, settings, answer, kept_at) VALUES (?, 'popular', 1, '', '[]', 1)`
		).run(S);
		asked = [];
		loads = [];
	}

	it('refuses one whose index lists a source another has, before fetching anything, naming it', async () => {
		await aInstalled();
		const e = await ext.install(B, 3000, counting, claims('Example B', [S])).catch((x) => x);
		expect(e).toBeInstanceOf(ext.SourceHeldError);
		expect(e.message).toBe('Example A already has one of its sources: remove it first');
		expect(e.holder).toEqual({ pkg: A, name: 'Example A' });
		expect(asked).toEqual([]);
		expect(loads).toEqual([]);
		expect(inStore(mangadex)).toBe(false);
		expect(pkgs()).toEqual([A]);
		expect(holders()).toEqual([{ id: S, pkg: A }]);
		expect(kept()).toBe(1);
		// Removing the one that has it lets the other in.
		ext.remove(A);
		await ext.install(B, 4000, counting, claims('Example B', [S]));
		expect(pkgs()).toEqual([B]);
		expect(holders()).toEqual([{ id: S, pkg: B }]);
	});

	it('refuses by the engine’s word when the index did not say, and keeps nothing', async () => {
		await aInstalled(entry(B, 'Example B', 'mangadex.apk', ['999']));
		const e = await ext.install(B, 3000, counting, claims('Example B', ['999', S])).catch((x) => x);
		expect(e).toBeInstanceOf(ext.SourceHeldError);
		expect(e.message).toBe('Example A already has one of its sources: remove it first');
		// Fetched and loaded, then refused before anything was written: its APK is not kept.
		expect(asked).toEqual([`${BASE}mangadex.apk`]);
		expect(loads).toHaveLength(1);
		expect(inStore(mangadex)).toBe(false);
		expect(inStore(webtoons)).toBe(true);
		expect(pkgs()).toEqual([A]);
		expect(holders()).toEqual([{ id: S, pkg: A }]);
		expect(kept()).toBe(1);
	});

	it('keeps the APK it refused when an installed extension’s is the same file', async () => {
		await aInstalled(entry(B, 'Example B', 'webtoons.apk', ['999']));
		await expect(ext.install(B, 3000, counting, claims('Example B', [S]))).rejects.toBeInstanceOf(
			ext.SourceHeldError
		);
		expect(inStore(webtoons)).toBe(true);
		expect(ext.extensionFor(S)!.pkg).toBe(A);
	});

	it('refuses the first when the second came first, and tells a fork named as its original by its package', async () => {
		files[`${BASE}index.json`] = index(
			entry(A, 'Example A', 'webtoons.apk', [S, '7']),
			entry(B, 'Example A', 'mangadex.apk', [S, '7'])
		);
		await ext.addRepo(BASE, 1000, fetcher);
		await ext.install(B, 2000, fetcher, claims('Example A', [S, '7']));
		await expect(ext.install(A, 3000, fetcher, claims('Example A', [S, '7']))).rejects.toThrow(
			`Example A (${B}) already has 2 of its sources: remove it first`
		);
		expect(pkgs()).toEqual([B]);
		expect(holders()).toEqual([
			{ id: S, pkg: B },
			{ id: '7', pkg: B }
		]);
	});

	it('still updates one that holds its own sources', async () => {
		await aInstalled();
		files[`${BASE}index.json`] = index(
			{ ...entry(A, 'Example A', 'mangadex.apk', [S]), versionCode: '3' },
			entry(B, 'Example B', 'mangadex.apk', [S])
		);
		await ext.refreshRepo(1, 3000, fetcher);
		await ext.install(A, 4000, fetcher, claims('Example A', [S]));
		expect(ext.installed()[0]).toMatchObject({ pkg: A, versionCode: 3 });
		expect(holders()).toEqual([{ id: S, pkg: A }]);
	});

	it('answers INSTALL with the band, naming it, and says so in the log', async () => {
		await aInstalled();
		const { actions } = await import('../src/routes/browse/extensions/+page.server');
		const env = { url: process.env.ENGINE_URL, token: process.env.ENGINE_TOKEN };
		process.env.ENGINE_URL = 'http://127.0.0.1:1';
		process.env.ENGINE_TOKEN = 'engine-extensions';
		const logged: string[] = [];
		const error = console.error;
		console.error = (line: string) => void logged.push(line);
		try {
			const form = new FormData();
			form.set('pkg', B);
			const answer = (await actions.install({
				request: new Request('http://localhost/browse/extensions', { method: 'POST', body: form })
			} as never)) as { status: number; data: Record<string, unknown> };
			expect(answer).toMatchObject({
				status: 409,
				data: { pkg: B, message: 'Example A already has one of its sources: remove it first' }
			});
			expect(answer.data.signers).toBeUndefined();
			expect(logged).toEqual([
				`tsundoku: extensions: WARN ${B} refused: Example A already has one of its sources: remove it first`
			]);
		} finally {
			console.error = error;
			for (const [k, v] of [
				['ENGINE_URL', env.url],
				['ENGINE_TOKEN', env.token]
			] as const)
				if (v === undefined) delete process.env[k];
				else process.env[k] = v;
		}
		expect(pkgs()).toEqual([A]);
	});
});

describe('removing', () => {
	it('takes the extension and its APK, and keeps its sources’ settings for a reinstall', async () => {
		await ext.addRepo(BASE, 1000, fetcher);
		await ext.install(PKG, 2000, fetcher, loader);
		ext.keepPreferences('2522335540328470744', [
			{ key: 'quality', switchPreferenceCompat: { title: 'HD', value: true } }
		]);

		ext.remove(PKG);
		expect(ext.installed()).toEqual([]);
		expect(ext.extensionFor('2522335540328470744')).toBeNull();
		expect(existsSync(join(store, `${handleOf(webtoons)}.apk`))).toBe(false);
		expect(ext.preferences('2522335540328470744')).toHaveLength(1);
	});
});

describe('a source’s preferences', () => {
	const described = [
		{
			key: 'mirror',
			listPreference: {
				title: 'Mirror',
				entries: ['A', 'B'],
				entryValues: ['a', 'b'],
				valueIndex: 0
			}
		},
		{ key: 'adult', switchPreferenceCompat: { title: 'Show adult', value: false } },
		{
			key: 'tags',
			multiSelectListPreference: {
				title: 'Tags',
				entries: ['x', 'y'],
				entryValues: ['x', 'y'],
				values: []
			}
		}
	];

	it('keeps what the source describes, and tsundoku’s values over the source’s defaults', () => {
		ext.keepPreferences('1', described);
		expect(ext.setPreference('1', 'mirror', 1)).toBe(true);
		expect(ext.setPreference('1', 'adult', true)).toBe(true);
		expect(ext.setPreference('1', 'tags', ['y'])).toBe(true);
		expect(ext.setPreference('1', 'nope', true)).toBe(false);

		// The source describes itself again (a new version), with its defaults.
		ext.keepPreferences('1', [
			...described,
			{ key: 'new', editTextPreference: { title: 'New', value: '' } }
		]);
		const byKey = Object.fromEntries(ext.preferences('1').map((p) => [p.key, p]));
		expect(byKey.mirror).toEqual({
			key: 'mirror',
			listPreference: { ...described[0].listPreference, valueIndex: 1 }
		});
		expect((byKey.adult.switchPreferenceCompat as { value: boolean }).value).toBe(true);
		expect((byKey.tags.multiSelectListPreference as { values: string[] }).values).toEqual(['y']);
		expect(byKey.new).toBeDefined();
	});
});
