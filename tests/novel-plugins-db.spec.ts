import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

// Before anything imports db.ts: getDb() reads this once and memoises.
process.env.DATABASE_PATH = ':memory:';
const store = mkdtempSync(join(tmpdir(), 'tsundoku-novel-store-'));
process.env.NOVEL_STORE = store;

const { getDb } = await import('$lib/server/db');
const plugins = await import('$lib/server/novels/plugins');
const solver = await import('$lib/server/novels/solver');
const { NotPublicError } = await import('$lib/server/net-guard');
const { NO_EXT_FILTERS } = await import('$lib/library/ext-filters');
const { parseIndex, langCode, newer, repoUrl, isNovelRepoAddress, NovelRepoError } =
	await import('$lib/library/lnreader-index');
type Fetcher = import('$lib/server/novels/plugins').Fetcher;

// LNReader repositories and plugins (doc/NOVELS.md).

afterAll(() => rmSync(store, { recursive: true, force: true }));

const REPO =
	'https://raw.githubusercontent.com/LNReader/lnreader-plugins/plugins/v3.0.0/.dist/plugins.min.json';
// Shaped as the repository's real entries.
const entry = (id: string, version: string, lang = 'English') => ({
	id,
	name: id === 'royalroad' ? 'Royal Road' : id,
	site: `https://www.${id}.com/`,
	lang,
	version,
	url: `https://raw.githubusercontent.com/lnreader/lnreader-plugins/plugins/v3.0.0/.js/src/plugins/english/${id}.js`,
	iconUrl: `https://raw.githubusercontent.com/lnreader/lnreader-plugins/plugins/v3.0.0/public/static/src/en/${id}/icon.png`
});

let files: Record<string, string>;
const fetcher: Fetcher = async (url) => ({
	ok: url in files,
	status: url in files ? 200 : 404,
	text: async () => files[url]
});
let loads: string[];
const loader = async (file: string) => {
	loads.push(file);
	return { name: 'Royal Road', version: '2.3.4' };
};

const db = getDb();
beforeEach(() => {
	db.exec(`DELETE FROM novel_plugins; DELETE FROM novel_repos;`);
	loads = [];
	files = {
		[REPO]: JSON.stringify([entry('royalroad', '2.3.4'), entry('ranobes', '1.0.0', 'Русский')]),
		[entry('royalroad', '').url]: 'exports.default = { id: "royalroad" }; // v1'
	};
});

describe('an index', () => {
	it('reads plugins, their languages as codes, and drops what it can’t trust', () => {
		const got = parseIndex([
			entry('royalroad', '2.3.4'),
			entry('arnovel', '2.3.0', '‎العربية'),
			{ ...entry('evil/../x', '1'), id: 'evil/../x' },
			{ ...entry('plain', '1'), url: 'http://insecure.example/p.js' },
			entry('royalroad', '9.9.9')
		]);
		expect(got.map((l) => [l.id, l.lang])).toEqual([
			['royalroad', 'en'],
			['arnovel', 'ar']
		]);
		expect(() => parseIndex({})).toThrow(NovelRepoError);
		expect(() => parseIndex([])).toThrow(/no plugins/);
	});

	it('knows LNReader’s language names, and compares versions as numbers', () => {
		expect(['日本語', '中文, 汉语, 漢語', 'Bahasa Indonesia', 'Klingon'].map(langCode)).toEqual([
			'ja',
			'zh',
			'id',
			'klingon'
		]);
		expect(newer('2.3.10', '2.3.4')).toBe(true);
		expect(newer('2.3.4', '2.3.4')).toBe(false);
		expect(newer('1.9', '2.0.0')).toBe(false);
	});

	it('takes an https .json address, and tells one from a Mihon repository’s', () => {
		expect(repoUrl(REPO)).toBe(REPO);
		expect(() => repoUrl('http://x/plugins.min.json')).toThrow(/https/);
		expect(() => repoUrl('https://x/plugins/')).toThrow(/\.json/);
		expect(isNovelRepoAddress(REPO)).toBe(true);
		expect(
			isNovelRepoAddress(
				'https://raw.githubusercontent.com/keiyoushi/extensions/repo/index.min.json'
			)
		).toBe(false);
	});
});

describe('repositories', () => {
	it('answers with what an address holds, then adds it', async () => {
		const p = await plugins.previewNovelRepo(REPO, fetcher);
		expect([p.name, p.listings.length]).toEqual(['LNReader', 2]);
		const id = await plugins.addNovelRepo(REPO, 1_000, fetcher);
		expect(plugins.listNovelRepos()).toMatchObject([
			{ id, name: 'LNReader', plugins: 2, installed: 0 }
		]);
	});

	it('keeps a repository that stopped answering, and its listings', async () => {
		const id = await plugins.addNovelRepo(REPO, 1_000, fetcher);
		files = {};
		expect(await plugins.refreshNovelRepo(id, 2_000, fetcher)).toBe(false);
		expect(plugins.listNovelRepos()[0]).toMatchObject({ failedAt: 2_000, plugins: 2 });
	});
});

describe('a plugin', () => {
	it('is installed pinned by its hash, after it loads in the host', async () => {
		await plugins.addNovelRepo(REPO, 1_000, fetcher);
		await plugins.installPlugin('royalroad', 1_000, fetcher, loader);
		const [p] = plugins.installedPlugins();
		expect(p).toMatchObject({
			id: 'royalroad',
			name: 'Royal Road',
			lang: 'en',
			version: '2.3.4',
			failed: '',
			update: null
		});
		expect(existsSync(p.file)).toBe(true);
		expect(loads).toEqual([p.file]);
	});

	it('updates, keeps the previous file a week for BACK TO, and goes back', async () => {
		await plugins.addNovelRepo(REPO, 1_000, fetcher);
		await plugins.installPlugin('royalroad', 1_000, fetcher, loader);
		const first = plugins.installedPlugins()[0].file;
		files[REPO] = JSON.stringify([entry('royalroad', '2.3.5')]);
		files[entry('royalroad', '').url] = 'exports.default = { id: "royalroad" }; // v2';
		await plugins.refreshNovelRepo(1, 2_000, fetcher);
		expect(plugins.installedPlugins()[0].update).toBe('2.3.5');
		await plugins.installPlugin(
			'royalroad',
			2_000,
			async (u, t) => fetcher(u, t),
			async () => ({
				name: 'Royal Road',
				version: '2.3.5'
			})
		);
		const after = plugins.installedPlugins()[0];
		expect([after.version, after.previousVersion, after.update]).toEqual(['2.3.5', '2.3.4', null]);
		expect(plugins.backPlugin('royalroad', 2_000 + plugins.KEEP_PREVIOUS_MS + 1)).toBe(false);
		expect(plugins.backPlugin('royalroad', 3_000)).toBe(true);
		expect(plugins.installedPlugins()[0]).toMatchObject({ version: '2.3.4', file: first });
	});

	it('is kept, and says so, when it won’t load', async () => {
		await plugins.addNovelRepo(REPO, 1_000, fetcher);
		await plugins.installPlugin('royalroad', 1_000, fetcher, async () => {
			throw new Error('SyntaxError');
		});
		expect(plugins.installedPlugins()[0].failed).toBe('SyntaxError');
	});

	it('is removed with its file, and is obsolete when no repository lists it', async () => {
		await plugins.addNovelRepo(REPO, 1_000, fetcher);
		await plugins.installPlugin('royalroad', 1_000, fetcher, loader);
		const file = plugins.installedPlugins()[0].file;
		plugins.removeNovelRepo(1);
		expect(plugins.installedPlugins()[0].obsolete).toBe(true);
		plugins.removePlugin('royalroad');
		expect(plugins.installedPlugins()).toEqual([]);
		expect(existsSync(file)).toBe(false);
	});
});

describe('two repositories listing one plugin', () => {
	const ONE = 'https://one.example/plugins.min.json';
	const TWO = 'https://two.example/plugins.min.json';
	const X = 'exampleplugin';
	const own = (id: string, version: string, repo: string) => ({
		id,
		name: id === X ? 'Example Plugin' : 'Other Plugin',
		site: `https://${id}.example/`,
		lang: 'English',
		version,
		url: `${new URL(repo).origin}/${id}-${version}.js`,
		iconUrl: `${new URL(repo).origin}/${id}.png`
	});
	/** [repo] lists [versions] of X (none: only another plugin, as an index is never empty). */
	const lists = (repo: string, ...versions: string[]) => {
		const entries = versions.length
			? versions.map((v) => own(X, v, repo))
			: [own('otherplugin', '1.0.0', repo)];
		files[repo] = JSON.stringify(entries);
		for (const e of entries) files[e.url] = `exports.default = { id: "${e.id}" }; // ${e.version}`;
	};
	const quiet = async () => ({ name: 'Example Plugin', version: '' });
	const row = () =>
		db.prepare(`SELECT repo_id, version FROM novel_plugins WHERE id = ?`).get(X) as {
			repo_id: number | null;
			version: string;
		};
	const mine = () => plugins.installedPlugins().find((p) => p.id === X)!;
	/** Both repositories added, X installed at 1.0.0 from [from]. */
	async function installedFrom(from: 'one' | 'two') {
		lists(ONE, ...(from === 'one' ? ['1.0.0'] : []));
		lists(TWO, ...(from === 'two' ? ['1.0.0'] : []));
		const one = await plugins.addNovelRepo(ONE, 1_000, fetcher);
		const two = await plugins.addNovelRepo(TWO, 1_000, fetcher);
		await plugins.installPlugin(X, 1_000, fetcher, quiet);
		expect(row()).toEqual({ repo_id: from === 'one' ? one : two, version: '1.0.0' });
		return { one, two };
	}

	it('offers and installs the update of the repository it came from, though a lower one lists it', async () => {
		const { one, two } = await installedFrom('two');
		lists(ONE, '1.0.0');
		lists(TWO, '1.1.0');
		await plugins.refreshNovelRepo(one, 2_000, fetcher);
		await plugins.refreshNovelRepo(two, 2_000, fetcher);
		expect(mine().update).toBe('1.1.0');
		await plugins.installPlugin(X, 3_000, fetcher, quiet);
		expect(row()).toEqual({ repo_id: two, version: '1.1.0' });
	});

	it('never offers another repository’s newer version, even when its own stopped answering', async () => {
		const { one, two } = await installedFrom('two');
		lists(ONE, '1.1.0');
		await plugins.refreshNovelRepo(one, 2_000, fetcher);
		expect(mine().update).toBeNull();
		delete files[TWO];
		expect(await plugins.refreshNovelRepo(two, 3_000, fetcher)).toBe(false);
		expect(mine().update).toBeNull();
		await plugins.installPlugin(X, 4_000, fetcher, quiet);
		expect(row()).toEqual({ repo_id: two, version: '1.0.0' });
	});

	it('says its repository no longer lists it, when only another one does', async () => {
		const { one, two } = await installedFrom('one');
		lists(ONE);
		lists(TWO, '1.1.0');
		await plugins.refreshNovelRepo(one, 2_000, fetcher);
		await plugins.refreshNovelRepo(two, 2_000, fetcher);
		expect(mine()).toMatchObject({ update: null, obsolete: false });
		await expect(plugins.installPlugin(X, 3_000, fetcher, quiet)).rejects.toThrow(
			`one.example no longer lists ${X}`
		);
		expect(row()).toEqual({ repo_id: one, version: '1.0.0' });
	});

	it('updates from any repository that lists it once its own was removed', async () => {
		const { one, two } = await installedFrom('one');
		lists(TWO, '1.1.0');
		await plugins.refreshNovelRepo(two, 2_000, fetcher);
		plugins.removeNovelRepo(one);
		expect(row().repo_id).toBeNull();
		expect(mine().update).toBe('1.1.0');
		await plugins.installPlugin(X, 3_000, fetcher, quiet);
		expect(row()).toEqual({ repo_id: two, version: '1.1.0' });
	});

	it('REPOSITORY finds it under either repository, and the row stays the first one’s', async () => {
		lists(ONE, '1.0.0');
		lists(TWO, '1.1.0');
		const one = await plugins.addNovelRepo(ONE, 1_000, fetcher);
		const two = await plugins.addNovelRepo(TWO, 1_000, fetcher);
		const under = (repo: number) =>
			plugins
				.pluginsAvailable({
					filters: { ...NO_EXT_FILTERS, repo: `n${repo}` },
					languages: []
				})
				.rows.map((r) => [r.id, r.repoId, r.version]);
		expect(under(two)).toEqual([[X, one, '1.0.0']]);
		expect(under(one)).toEqual([[X, one, '1.0.0']]);
		expect(plugins.pluginsAvailable({ languages: [] }).rows).toHaveLength(1);
	});
});

describe('the host the app builds', () => {
	it('solves a site’s check with the app’s own solver', () => {
		// The one line that puts the solver into production. Every other spec builds
		// its own host with its own solve, so nothing would notice this going.
		const opts = plugins.hostOptions();
		expect(opts.solve).toBe(solver.solveChallenge);
		expect(opts.store).toBe(store);
	});

	it('fetches a page bound to the solver’s browser through the app’s own solver', () => {
		// The same line for page mode: without it the host would ask for pages
		// and hear only "this app has no solver to fetch a page through".
		const opts = plugins.hostOptions();
		expect(opts.page).toBe(solver.fetchPage);
		// Nothing a spec sets for itself leaks into the app's own host.
		expect(opts.refusedMs).toBeUndefined();
		expect(opts.allow).toBeUndefined();
	});
});

describe('a plugin installed where there was no host yet', () => {
	const bridge = globalThis as { __tsundokuPlugins?: unknown };
	afterEach(() => delete bridge.__tsundokuPlugins);
	const failedWith = async (why: string) => {
		await plugins.addNovelRepo(REPO, 1_000, fetcher);
		await plugins.installPlugin('royalroad', 1_000, fetcher, async () => {
			throw new Error(why);
		});
	};
	const stored = () =>
		(db.prepare(`SELECT failed FROM novel_plugins`).get() as { failed: string }).failed;

	it('names the failure the stand-in really throws', async () => {
		// The build's own stand-in for the child process (web/node-stubs.js).
		const { nodeStubs } = await import('../web/node-stubs.js');
		const code = await nodeStubs().load('\0node-stub:child_process');
		const mod = await import(`data:text/javascript,${encodeURIComponent(code!)}`);
		expect(() => mod.fork('x')).toThrow(plugins.NO_HOST_YET);
	});

	it('works again once there is one, for good', async () => {
		await failedWith(plugins.NO_HOST_YET);
		expect(plugins.installedPlugins()[0].failed).toBe(plugins.NO_HOST_YET);
		bridge.__tsundokuPlugins = {};
		expect(plugins.installedPlugins()[0].failed).toBe('');
		expect(plugins.pluginView(false).current.map((p) => p.id)).toEqual(['royalroad']);
		expect(stored()).toBe('');
	});

	it('keeps a failure of its own', async () => {
		bridge.__tsundokuPlugins = {};
		for (const why of ['SyntaxError', `${plugins.NO_HOST_YET}, it says`]) {
			db.exec(`DELETE FROM novel_plugins; DELETE FROM novel_repos;`);
			await failedWith(why);
			expect(plugins.installedPlugins()[0].failed).toBe(why);
			expect(stored()).toBe(why);
		}
	});

	it('is left alone on a self-hosted server', async () => {
		await failedWith(plugins.NO_HOST_YET);
		plugins.installedPlugins();
		expect(stored()).toBe(plugins.NO_HOST_YET);
	});
});

describe('a plugin’s file, on the reader’s own network (doc/EXTENSION-ENGINE.md)', () => {
	// A repository on the reader's own server, added from a typed address. The
	// plugin's file is fetched for real: nothing listens on port 1, so getting
	// past the guard ends in a refused connection, never in NotPublicError.
	const OWN = 'https://127.0.0.1:1/plugins.min.json';
	async function addOwn(pluginUrl: string) {
		files = { [OWN]: JSON.stringify([{ ...entry('royalroad', '2.3.4'), url: pluginUrl }]) };
		await plugins.addNovelRepo(OWN, Date.now(), fetcher);
	}

	it('fetches a plugin served from the repository’s own address', async () => {
		await addOwn('https://127.0.0.1:1/royalroad.js');
		const e = await plugins
			.installPlugin('royalroad', Date.now(), undefined, loader)
			.catch((x) => x);
		expect(e).toBeInstanceOf(Error);
		expect(e).not.toBeInstanceOf(NotPublicError);
		expect(loads).toEqual([]);
	});

	it('refuses a plugin its index names on another local address, such as a mapped IPv6 one', async () => {
		await addOwn('https://[::ffff:127.0.0.1]:1/royalroad.js');
		await expect(
			plugins.installPlugin('royalroad', Date.now(), undefined, loader)
		).rejects.toBeInstanceOf(NotPublicError);
		expect(loads).toEqual([]);
	});

	it('refuses a plugin on a local address when its repository is on the internet', async () => {
		await addOwnFrom(REPO, 'https://192.168.1.10/royalroad.js');
		await expect(
			plugins.installPlugin('royalroad', Date.now(), undefined, loader)
		).rejects.toBeInstanceOf(NotPublicError);
	});

	async function addOwnFrom(repo: string, pluginUrl: string) {
		files = { [repo]: JSON.stringify([{ ...entry('royalroad', '2.3.4'), url: pluginUrl }]) };
		await plugins.addNovelRepo(repo, Date.now(), fetcher);
	}
});
