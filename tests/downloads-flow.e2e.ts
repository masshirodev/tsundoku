import Database from 'better-sqlite3';
import { execFileSync, type ChildProcess } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer as createNet, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Page } from '@playwright/test';
import { HOST_ARGS } from './helpers/host-args';
import { test, expect } from './fixtures';
import { E2E_TOKEN } from '../playwright.config';
import { spawnPreview, startPreview, stopPreview } from './highlights-preview';
import { revealOn } from './helpers/reveal';

/**
 * Downloading (Index Series Download, Index Downloads; doc/DOWNLOADS.md),
 * end to end, against a fake extension engine this spec serves. Turning
 * downloads on for the shared server would draw a DOWNLOAD row under the
 * specs that pin the series screen, so this spec runs its own preview of the
 * build, on its own seeded database, with ENGINE_URL pointing at the fake.
 * Nothing here can reach a real site.
 *
 * The queue starts paused and the fake has no pages to give (one case holds
 * that answer, so a download stands in progress while it reads the bands), so
 * nothing is ever written or imported: what's tested is every screen over tsundoku's
 * queue, read back from the database itself. The download is the worker's
 * spec's (engine-worker-db.spec.ts).
 */

/**
 * Where this copy's preview answers, filled in by `beforeAll`. Both the
 * preview's port and the fake engine's come from the OS, whatever a run sets:
 * under `--repeat-each` each copy is a worker of its own, and two copies on
 * fixed ports collide (EADDRINUSE, or one copy's cases on the other's server).
 */
const world = { base: '' };
const dbPath = join(tmpdir(), `tsundoku-e2e-downloads-${process.pid}.sqlite`);
const library = mkdtempSync(join(tmpdir(), 'tsundoku-e2e-downloads-library-'));
let server: ChildProcess | null = null;
let fake: Server | null = null;
let down = false;
/** The source lists a 31st chapter after this: REFRESH's test. */
let grow = false;
/** And a 32nd, for REFRESH over a selection, which runs after it. */
let grow32 = false;
/** A source whose search fails while set: DOWNLOADS' DID NOT ANSWER. */
let searchFails: string | null = null;
/**
 * While set, the source's answer to "which pages" and "which videos" is held: what
 * RESUME starts stays in progress until `release()`, which then fails it, as ever.
 */
let holding: { answers: (() => void)[]; asked: Set<string> } | null = null;
/** How many times each source was asked to search: what TRY AGAIN may add to. */
const searchCalls: Record<string, number> = {};
const ids = { linden: 0, hidden: 0, bato: 0 };
/** Lindenborough's entry ids by chapter number. */
const ch: Record<number, number> = {};
/** The hidden series' entry ids by chapter number. */
const hiddenCh: Record<number, number> = {};

const SOURCE = '111';
const TOONILY = '222';
const mangaId = (sourceId: string, url: string) =>
	`${sourceId}~${Buffer.from(url).toString('base64url')}`;
const SIDE = mangaId(SOURCE, '/manga/side');

// ---- the fake engine ----------------------------------------------------------------------

type Call = { method: string; sourceId: string; search?: string; mangaData?: { url: string } };

const chapters = (url: string, n: number) =>
	Array.from({ length: n }, (_, i) => ({
		url: url === '/manga/linden' ? `/c/${n - i}` : `${url}/c/${n - i}`,
		name: `Chapter ${n - i}`,
		scanlator: null,
		chapter_number: -1
	}));

/** Starts the fake on a port the OS gives, and answers that port. */
function startFake(): Promise<number> {
	fake = createServer((req, res) => {
		if (down) return req.socket.destroy();
		let raw = '';
		req.on('data', (c) => (raw += c));
		req.on('end', () => {
			const json = (v: unknown) =>
				res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(v));
			if (req.url === '/challenges') return json({ solving: {}, solved: {} });
			const b = JSON.parse(raw || '{}') as Call;
			const url = b.mangaData?.url ?? '';
			switch (b.method) {
				case 'getSearchManga':
					searchCalls[b.sourceId] = (searchCalls[b.sourceId] ?? 0) + 1;
					if (searchFails === b.sourceId)
						return res.writeHead(500).end(JSON.stringify({ error: 'fake: the site is down' }));
					return json({
						mangas:
							b.sourceId === SOURCE
								? [
										{ url: '/manga/linden', title: 'Lindenborough Heir', status: 1 },
										{ url: '/manga/side', title: 'Lindenborough: Side Stories', status: 2 },
										{ url: '/manga/hidden', title: 'Hidden One', status: 1 }
									]
								: [{ url: '/manga/dark', title: 'Lindenborough After Dark', status: 1 }],
						hasNextPage: false
					});
				case 'getDetailsManga':
					return json({
						url,
						title: url === '/manga/side' ? 'Lindenborough: Side Stories' : 'Lindenborough Heir',
						author: 'Someone',
						genre: 'Fantasy',
						status: 1,
						thumbnail_url: null
					});
				case 'getChapterList':
					return json(chapters(url, url === '/manga/side' ? 12 : grow32 ? 32 : grow ? 31 : 30));
				case 'getPageList':
				case 'getVideoList': {
					// Nothing is ever downloaded here: the queue is the subject.
					const none = () => res.writeHead(500).end(JSON.stringify({ error: 'fake: no pages' }));
					if (!holding) return none();
					holding.asked.add(b.method);
					holding.answers.push(none);
					return;
				}
				case 'supportLatestManga':
					return json(false);
				case 'filterSchemaManga':
					return json([]);
			}
			res.writeHead(404).end('{}');
		});
	});
	return new Promise((r) =>
		fake!.listen(0, '127.0.0.1', () => r((fake!.address() as AddressInfo).port))
	);
}

/**
 * The queue's series groups. Only inside the queue's list: the sidebar's foot
 * marks two of its rows `group` too (RESCAN and HELP open their groups with a
 * rule), so a bare `.group` counted them beside the queue's on a tablet.
 */
const queueGroups = (page: Page) => page.locator('.groups > .group');

// ---- the library ------------------------------------------------------------------------

function seed(): void {
	rmSync(dbPath, { force: true });
	execFileSync(process.execPath, ['--experimental-strip-types', 'scripts/seed.ts'], {
		env: { ...process.env, DATABASE_PATH: dbPath, NODE_NO_WARNINGS: '1' },
		stdio: 'pipe'
	});
	const db = new Database(dbPath);
	const root = (db.prepare(`SELECT id FROM roots WHERE name = 'Library'`).get() as { id: number })
		.id;
	const now = Date.UTC(2026, 9, 28, 14, 20);
	const series = (
		title: string,
		key: string,
		n: number,
		have: number,
		o: { hidden?: number; into?: Record<number, number> } = {}
	) => {
		const id = Number(
			db
				.prepare(
					`INSERT INTO series (root_id, title, kind, source, hue, added_at, indexed_at, origin_key, hidden)
					VALUES (?, ?, 'manhwa', 'mihon', 210, ?, ?, ?, ?)`
				)
				.run(root, title, now, now, key, o.hidden ?? 0).lastInsertRowid
		);
		const url = key.split(':').slice(2).join(':');
		for (let i = 1; i <= n; i++) {
			const e = Number(
				db
					.prepare(
						`INSERT INTO entries (series_id, position, label, added_at, file, bytes, page_count, available, source_url, read_at)
						VALUES (?, ?, ?, ?, ?, ?, 20, ?, ?, ?)`
					)
					.run(
						id,
						i,
						`Ch. ${i}`,
						now,
						i <= have ? `${title}/${i}.cbz` : '',
						i <= have ? 40_000_000 : 0,
						i <= have ? 1 : 0,
						url === '/manga/linden' ? `/c/${i}` : `${url}/c/${i}`,
						i <= 5 && i <= have ? now : null
					).lastInsertRowid
			);
			if (o.into) o.into[i] = e;
		}
		return id;
	};
	ids.linden = series('Lindenborough Heir', `mihon:${SOURCE}:/manga/linden`, 30, 10, { into: ch });
	ids.hidden = series('Hidden One', `mihon:${SOURCE}:/manga/hidden`, 3, 0, {
		hidden: 1,
		into: hiddenCh
	});
	ids.bato = series('Hoshikuzu no Kishi-dan', 'mihon:999:/manga/b', 5, 2);
	// Toonily: everything the library has from it is hidden, so it's searched only with reveal on.
	series('Toonily One', `mihon:${TOONILY}:/manga/t1`, 2, 0, { hidden: 1 });
	series('Toonily Two', `mihon:${TOONILY}:/manga/t2`, 2, 0, { hidden: 1 });
	const tag = Number(
		db.prepare(`INSERT INTO tags (namespace, value) VALUES ('source', 'bato.to')`).run()
			.lastInsertRowid
	);
	db.prepare(`INSERT INTO series_tags (series_id, tag_id) VALUES (?, ?)`).run(ids.bato, tag);

	// The engine's side: two installed sources (none for bato.to), and Lindenborough
	// already resolved, so no background ask rewrites its chapters under a test.
	for (const [id, pkg, name] of [
		[SOURCE, 'e2e.asura', 'Asura Scans'],
		[TOONILY, 'e2e.toonily', 'Toonily']
	]) {
		db.prepare(
			`INSERT INTO engine_extensions (pkg, name, kind, version_code, version_name, lib, handle, installed_at, updated_at)
			VALUES (?, ?, 'manga', 1, '1.0', '1.4', ?, 0, 0)`
		).run(pkg, name, pkg.padEnd(64, '0'));
		db.prepare(
			`INSERT INTO engine_sources (id, pkg, name, lang, base_url) VALUES (?, ?, ?, 'en', 'https://example.org')`
		).run(id, pkg, name);
	}
	db.prepare(
		`INSERT INTO engine_series (series_id, source_id, engine_url, title, resolved_at) VALUES (?, ?, '/manga/linden', 'Lindenborough Heir', ?)`
	).run(ids.linden, SOURCE, Date.now());
	const chap = db.prepare(
		`INSERT INTO engine_chapters (entry_id, engine_url, name, downloaded_at) VALUES (?, ?, ?, ?)`
	);
	for (let i = 1; i <= 30; i++) chap.run(ch[i], `/c/${i}`, `Chapter ${i}`, i === 11 ? now : null);
	// Chapter 11 is written and not imported yet; 12 and 13 queued; 14 failed three times.
	const q = db.prepare(
		`INSERT INTO download_queue (entry_id, series_id, position, state, tries, queued_at) VALUES (?, ?, ?, ?, ?, ?)`
	);
	q.run(ch[12], ids.linden, 1, 'queued', 0, now);
	q.run(ch[13], ids.linden, 2, 'queued', 0, now);
	q.run(ch[14], ids.linden, 3, 'failed', 3, now);
	q.run(hiddenCh[1], ids.hidden, 4, 'queued', 0, now);
	q.run(hiddenCh[2], ids.hidden, 5, 'failed', 3, now);
	// Paused: the worker downloads nothing while the screens are tested.
	db.prepare(
		`INSERT INTO settings (key, value) VALUES ('downloads_paused_at', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`
	).run(String(now));
	db.close();
}

/** The queue as the database holds it: entry id → state. */
function queued(): Map<number, string> {
	const db = new Database(dbPath, { readonly: true });
	try {
		return new Map(
			(
				db.prepare(`SELECT entry_id, state FROM download_queue`).all() as {
					entry_id: number;
					state: string;
				}[]
			).map((r) => [r.entry_id, r.state])
		);
	} finally {
		db.close();
	}
}

const freePort = () =>
	new Promise<number>((ok, no) => {
		const probe = createNet();
		probe.once('error', no);
		probe.listen(0, '127.0.0.1', () => {
			const { port } = probe.address() as AddressInfo;
			probe.close(() => ok(port));
		});
	});

test.describe.configure({ mode: 'serial' });
// eslint-disable-next-line no-empty-pattern -- Playwright needs the object pattern
test.use({ baseURL: async ({}, use) => use(world.base) });

test.beforeAll(async () => {
	// This hook seeds a database and spawns a preview, then polls up to 60 s
	// for it: all inside the default 30 s hook budget, where `work-end-frame`'s
	// same shape ran past 30 s on a loaded machine. Measured at 3 s here,
	// at a load average of 20 with other runs at work; the house budget is
	// 120 s so a loaded gate fails a case, never the hook. In a hook,
	// `test.setTimeout` sets the hook's own budget (Playwright's test.d.ts).
	test.setTimeout(120_000);
	seed();
	const engine = await startFake();
	const port = await freePort();
	world.base = `http://localhost:${port}`;
	// startPreview, not a bare poll: with a port the OS handed out, something
	// else may already answer there, and a poll that takes any answer would run
	// the cases on that server; it also fails as soon as the preview exits.
	await startPreview(
		() =>
			(server = spawnPreview(port, {
				...process.env,
				DATABASE_PATH: dbPath,
				TSUNDOKU_TOKEN: E2E_TOKEN,
				ENGINE_URL: `http://127.0.0.1:${engine}`,
				ENGINE_TOKEN: 'e2e-engine-token',
				ENGINE_STORE: library,
				TSUNDOKU_ANILIST: 'off',
				LIBRARY_ROOT: library,
				COVER_DIR: join(library, 'covers'),
				// The copy's own data folder and backups, never the default
				// home (the live app's ~/.local/share/tsundoku on a box that
				// runs one) nor a fixed name another copy or file shares.
				TSUNDOKU_HOME: join(library, 'home'),
				BACKUP_DIR: join(library, 'backups')
			})),
		world.base,
		'the downloads preview'
	);
});

test.afterAll(async () => {
	await stopPreview(server);
	fake?.close();
	rmSync(dbPath, { force: true });
	rmSync(library, { recursive: true, force: true });
});

const row = (page: import('@playwright/test').Page, n: number) => page.locator(`#entry-${ch[n]}`);

test('the DOWNLOAD row and every chapter state (state 1)', async ({ page }) => {
	await page.goto(`/series/${ids.linden}`);
	const dl = page.locator('.dl-row');
	// The label is also its "?" (doc/HELP.md): the word, then the mark.
	await expect(dl.locator('.label')).toHaveText('DOWNLOAD?');
	await expect(dl.locator('.label')).toHaveAccessibleName('Help: downloading');
	await expect(dl.locator('.lk-a')).toHaveText('20 unread chapters not downloaded');
	await expect(dl.locator('.lk-b')).toHaveText('2 QUEUED · 1 FAILED · CH. 14 FAILED');
	await expect(dl.locator('.lcs.inline .lc')).toHaveText([
		'NEXT 10',
		'ALL 16',
		'REFRESH',
		'FOLLOW'
	]);
	// The mock's literals, the LINK row's: pinned so a tidy-up can't round them.
	await expect(dl).toHaveCSS('min-height', '68px');
	await expect(dl.locator('.lk-a')).toHaveCSS('font-size', '15px');
	await expect(dl.locator('.lk-b')).toHaveCSS('font-size', '13px');

	await expect(row(page, 10).locator('.status .long')).toHaveText('');
	await expect(row(page, 11).locator('.status .long')).toHaveText('IMPORTING');
	await expect(row(page, 12).locator('.status .long')).toHaveText('QUEUED');
	await expect(row(page, 14).locator('.status .long')).toHaveText('FAILED · 3 TRIES');
	// A source serves it, so a chapter with no file reads online, and ↓ downloads
	// it apart (doc/READING-ONLINE.md).
	await expect(row(page, 16).locator('.status .long')).toHaveText('ONLINE');
	await expect(row(page, 16).locator('.dl-cell')).toHaveText('↓');
	await expect(row(page, 14).locator('.dl-cell')).toHaveText('RETRY');
	await expect(row(page, 10).locator('.dl-cell')).toHaveText('');
	// FAILED: full ink and a 3px ink rule, no new colour.
	await expect(row(page, 14).locator('.entry-btn')).toHaveCSS(
		'box-shadow',
		/3px 0px 0px 0px inset/
	);
	await expect(page.locator('.file-meta')).toContainText(
		'10 OF 30 DOWNLOADED · 2 QUEUED · 1 FAILED'
	);
});

test('NEXT 10 queues the next ten unread chapters with no file', async ({ page }) => {
	await page.goto(`/series/${ids.linden}`);
	await page.locator('.dl-row .lcs.inline').getByRole('button', { name: 'NEXT 10' }).click();
	await expect(row(page, 15).locator('.status .long')).toHaveText('QUEUED');
	const q = queued();
	for (const n of [15, 16, 17, 18, 19, 20, 21, 22, 23, 24]) expect(q.get(ch[n])).toBe('queued');
	expect(q.has(ch[25])).toBe(false);
});

test('↓ queues a row and RETRY retries a failed one; the row itself reads', async ({ page }) => {
	await page.goto(`/series/${ids.linden}`);
	await row(page, 14).locator('.dl-cell').click();
	await expect(row(page, 14).locator('.status .long')).toHaveText('QUEUED');
	expect(queued().get(ch[14])).toBe('queued');
	await row(page, 25).locator('.dl-cell').click();
	await expect(row(page, 25).locator('.status .long')).toHaveText('QUEUED');
	expect(queued().get(ch[25])).toBe('queued');
});

test('ALL asks first and queues every unread chapter with no file (state 3)', async ({ page }) => {
	// Back to the seeded queue (12, 13, 14): ten or fewer left would show NEXT alone.
	const db = new Database(dbPath);
	db.prepare(`DELETE FROM download_queue WHERE series_id = ? AND entry_id NOT IN (?, ?, ?)`).run(
		ids.linden,
		ch[12],
		ch[13],
		ch[14]
	);
	db.close();
	await page.goto(`/series/${ids.linden}`);
	const all = page.locator('.dl-row .lcs.inline').getByRole('link', { name: /^ALL / });
	await expect(all).toHaveText('ALL 16');
	await all.click();
	await expect(page).toHaveURL(/download=all/);
	const sheet = page.getByRole('dialog');
	await expect(sheet).toContainText('DOWNLOAD 16 CHAPTERS?');
	await expect(sheet).toContainText('CH. 15 – 30 · EVERY UNREAD CHAPTER WITH NO FILE');
	await expect(sheet).toContainText('ABOUT 640 MB ON /MNT/HDD2 · 40 MB A CHAPTER IN THIS SERIES');
	await sheet.getByRole('button', { name: 'DOWNLOAD 16' }).click();
	await expect(page).not.toHaveURL(/download=all/);
	await expect(row(page, 30).locator('.status .long')).toHaveText('QUEUED');
	for (let n = 15; n <= 30; n++) expect(queued().get(ch[n])).toBe('queued');
});

test('a source no extension has draws no DOWNLOAD row (state 4)', async ({ page }) => {
	await page.goto(`/series/${ids.bato}`);
	await expect(page.locator('.dl-row')).toHaveCount(0);
	await expect(page.locator('.file-meta')).toContainText('BATO.TO · NO EXTENSION HERE');
	await expect(page.locator('.entry.missing .status .long').first()).toHaveText('NOT DOWNLOADED');
});

test('the queue: failures first, series in order, RETRY and TO THE TOP (state 8)', async ({
	page
}) => {
	// A failure of its own again, for the queue's FAILED row.
	const db = new Database(dbPath);
	db.prepare(`UPDATE download_queue SET state = 'failed', tries = 3 WHERE entry_id = ?`).run(
		ch[14]
	);
	db.close();
	await page.goto('/');
	await expect(page.locator('.band.act').filter({ hasText: 'FAILED' })).toContainText(
		'01 DOWNLOAD FAILED'
	);
	await page.locator('.queue-cell').click();
	await expect(page).toHaveURL(/\/downloads$/);
	await expect(page.locator('.fail')).toHaveCount(1);
	await expect(page.locator('.fail .f-t')).toHaveText('Lindenborough Heir · Chapter 14');
	await expect(page.locator('.fail .f-m')).toHaveText('FAILED · 3 TRIES');
	// The hidden series' chapter is neither counted nor named with reveal off.
	await expect(queueGroups(page)).toHaveCount(1);
	await expect(page.getByText('Hidden One')).toHaveCount(0);

	await page.locator('.fail').getByRole('button', { name: 'RETRY' }).click();
	await expect(page.locator('.fail')).toHaveCount(0);
	expect(queued().get(ch[14])).toBe('queued');

	await page.locator('.g-more').click();
	await page.getByRole('button', { name: '↑ TO THE TOP' }).click();
	await expect
		.poll(() => {
			const db = new Database(dbPath, { readonly: true });
			const first = db
				.prepare(`SELECT series_id FROM download_queue ORDER BY position LIMIT 1`)
				.get() as { series_id: number };
			db.close();
			return first.series_id;
		})
		.toBe(ids.linden);
});

test('reveal on counts and names the hidden series (state 12)', async ({ page }) => {
	await revealOn(page.context());
	await page.goto('/downloads');
	await expect(page.locator('.fail')).toHaveCount(1);
	await expect(queueGroups(page)).toHaveCount(2);
	await expect(queueGroups(page).nth(1).locator('.hidden-badge')).toHaveText('HIDDEN');
	await page.context().clearCookies({ name: 'tsundoku_reveal' });
});

test('NEXT 10 works without script, as a form post', async ({ browser }) => {
	const ctx = await browser.newContext({
		javaScriptEnabled: false,
		baseURL: world.base,
		storageState: test.info().project.use.storageState
	});
	const page = await ctx.newPage();
	// A series of its own, so what's queued is all this test's.
	const db = new Database(dbPath);
	db.prepare(`DELETE FROM download_queue WHERE series_id = ?`).run(ids.linden);
	db.close();
	await page.goto(`/series/${ids.linden}`);
	await page.locator('.dl-row .lcs.inline').getByRole('button', { name: 'NEXT 10' }).click();
	await page.waitForLoadState();
	expect([...queued().keys()].filter((id) => Object.values(ch).includes(id))).toHaveLength(10);
	await ctx.close();
});

test('searching the sources works without script: the server waits for every source', async ({
	browser
}) => {
	const ctx = await browser.newContext({
		javaScriptEnabled: false,
		baseURL: world.base,
		storageState: test.info().project.use.storageState
	});
	const page = await ctx.newPage();
	await page.goto('/downloads/search?q=linden');
	await expect(page.locator('.label')).toContainText('01 — 1 OF 1 SOURCE ANSWERED');
	await expect(page.locator('a.hit')).toHaveCount(2);
	await expect(page.locator('.hit.ghost')).toHaveCount(0);
	await ctx.close();
});

test('library search carries the query to the sources, leaving out a mostly hidden one', async ({
	page
}) => {
	await page.goto('/search?q=linden');
	const to = page.locator('a.to-sources');
	// Toonily is all hidden here: with reveal off it is neither asked nor counted.
	await expect(to).toContainText('1 SOURCE · RESULTS ARRIVE ONE BY ONE');
	await to.click();
	await expect(page).toHaveURL(/\/downloads\/search\?q=linden$/);
	await expect(page.locator('.g-head')).toHaveCount(1);
	await expect(page.locator('.g-head').first()).toContainText('ASURA SCANS');
	const hits = page.locator('a.hit');
	await expect(hits).toHaveCount(2);
	// The library's copy says so and opens it; the hidden series is dropped, not dimmed.
	await expect(hits.nth(0).locator('.m')).toContainText('IN LIBRARY ·');
	await expect(hits.nth(0).locator('.open')).toHaveText('OPEN →');
	await expect(hits.nth(0).locator('mark')).toHaveText('Linden');
	await expect(hits.nth(1).locator('.t')).toHaveText('Lindenborough: Side Stories');
	await expect(page.getByText('Hidden One')).toHaveCount(0);
	await expect(page.getByText('After Dark')).toHaveCount(0);
});

test('reveal on asks the mostly hidden source too', async ({ page }) => {
	await revealOn(page.context());
	await page.goto('/downloads/search?q=linden');
	await expect(page.locator('.g-head')).toHaveCount(2);
	await expect(page.getByText('Lindenborough After Dark')).toBeVisible();
	await page.context().clearCookies({ name: 'tsundoku_reveal' });
});

test('TRY ALL AGAIN and TRY AGAIN ask only the source that did not answer, and ask opens no hidden source', async ({
	page
}) => {
	const reveal = (on: boolean) =>
		on ? revealOn(page.context()) : page.context().clearCookies({ name: 'tsundoku_reveal' });
	const calls = () => ({ asura: searchCalls[SOURCE] ?? 0, toonily: searchCalls[TOONILY] ?? 0 });
	// Words of its own: the listing shares a source's answer to the same words
	// for ten minutes (src/lib/server/search-kept.ts), and the cases before
	// this one searched `linden`, so Asura Scans' kept answer was drawn and
	// its failure never asked. The fake answers any words alike.
	const q = `linden ${Date.now().toString(36)}`;
	const listing = `/downloads/search?${new URLSearchParams({ q })}`;
	// Inside reveal both sources are asked; Asura Scans' site is down.
	await reveal(true);
	searchFails = SOURCE;
	try {
		await page.goto(listing);
		const failed = page.locator('details.fold.unanswered');
		await expect(failed.locator('summary')).toContainText('1 DID NOT ANSWER');
		await expect(page.getByText('Lindenborough After Dark')).toBeVisible();
		await failed.locator('summary').click();
		await expect(failed).toContainText('ASURA SCANS · EN · DID NOT ANSWER IN 20 S');

		// TRY AGAIN while it is still down: Asura Scans is asked once more, Toonily not at all.
		let before = calls();
		const askedAgain = page.waitForResponse((r) => r.url().includes('/downloads/search/ask?'));
		await failed.getByRole('link', { name: 'TRY AGAIN', exact: true }).click();
		expect((await askedAgain).status()).toBe(200);
		await expect(failed.locator('summary')).toContainText('1 DID NOT ANSWER');
		expect(calls()).toEqual({ asura: before.asura + 1, toonily: before.toonily });
		// In place: the page was not loaded again, and Toonily's answer is still drawn.
		expect(new URL(page.url()).searchParams.get('q')).toBe(q);
		expect(new URL(page.url()).pathname).toBe('/downloads/search');
		await expect(page.getByText('Lindenborough After Dark')).toBeVisible();

		// Up again: TRY ALL AGAIN asks only the one that did not answer, and its answer joins the list.
		searchFails = null;
		before = calls();
		// The fold came back as it was left, open (`foldOpen`).
		await expect(failed).toHaveAttribute('open', '');
		await failed.getByRole('link', { name: 'TRY ALL AGAIN' }).click();
		await expect(page.locator('a.hit', { hasText: 'Lindenborough: Side Stories' })).toBeVisible();
		await expect(failed).toHaveCount(0);
		expect(calls()).toEqual({ asura: before.asura + 1, toonily: before.toonily });
	} finally {
		searchFails = null;
		await reveal(false);
	}

	// `ask` answers only for a source the page asks: Toonily, whose every
	// series here is hidden, is not found outside reveal, and is asked inside it.
	const ask = (source: string) =>
		page.request.get(`/downloads/search/ask?${new URLSearchParams({ q: 'linden', source })}`);
	const before = calls();
	expect((await ask(TOONILY)).status()).toBe(404);
	expect(calls().toonily).toBe(before.toonily);
	expect((await ask(SOURCE)).status()).toBe(200);
	await reveal(true);
	try {
		const inside = await ask(TOONILY);
		expect(inside.status()).toBe(200);
		expect(await inside.json()).toMatchObject({ ok: true });
		expect(calls().toonily).toBe(before.toonily + 1);
	} finally {
		await reveal(false);
	}
});

test('a preview adds to the library, lands on the series, and UNDO takes it back', async ({
	page
}) => {
	await page.goto(`/downloads/source/${SIDE}?q=linden`);
	const add = page.getByRole('button', { name: /ADD TO LIBRARY/ });
	// Reading first, adding beside it: the count is the list's.
	await expect(page.locator('.list .head')).toContainText('12 · ALL ONLINE');
	await expect(page.locator('.ch')).toHaveCount(12);
	await add.click();
	await expect(page).toHaveURL(/\/series\/\d+\?added=/);
	// ← goes back to the search it was added from, query kept.
	const back = page.getByRole('banner', { name: 'Series' }).locator('a.back');
	await expect(back.locator('.back-label')).toHaveText('SOURCES');
	await expect(back).toHaveAttribute('href', '/downloads/search?q=linden');
	await expect(page.locator('.band')).toContainText('ADDED TO THE LIBRARY');
	await expect(page.locator('.band')).toContainText('12 CHAPTERS · NONE DOWNLOADED');
	await expect(page.locator('.dl-row .lcs.inline .lc').first()).toHaveText('FIRST 10');
	// START reads chapter 1 online (doc/READING-ONLINE.md): it needn't wait for a file.
	await expect(page.locator('a.cta')).toHaveAttribute('aria-disabled', 'false');
	await page.getByRole('button', { name: 'UNDO' }).click();
	await expect(page).toHaveURL(/\/downloads\/source\//);
	// Gone from tsundoku: the preview is a preview again, not a redirect.
	await expect(page.getByRole('button', { name: /ADD TO LIBRARY/ })).toBeVisible();
});

test('a preview downloads too: our sheet says it adds it first, then ADD AND DOWNLOAD', async ({
	page
}) => {
	await page.goto(`/downloads/source/${SIDE}?q=linden`);
	const dl = page.locator('.dl-row');
	await expect(dl.locator('.lk-a')).toHaveText('12 unread chapters not downloaded');
	await expect(dl.locator('.lk-b')).toHaveText('ADDS IT TO YOUR LIBRARY FIRST · IT ASKS');
	await expect(dl.locator('.lcs.inline .lc')).toHaveText(['FIRST 10', 'ALL 12']);
	// Asking is ours, not the browser's: a confirm() would fail this.
	const dialogs: string[] = [];
	page.on('dialog', (d) => {
		dialogs.push(d.message());
		void d.dismiss();
	});
	await dl.locator('.lcs.inline').getByRole('button', { name: 'ALL 12' }).click();
	const sheet = page.getByRole('dialog', { name: 'DOWNLOADING ADDS IT TO YOUR LIBRARY' });
	await expect(sheet).toContainText('LINDENBOROUGH: SIDE STORIES GOES INTO YOUR LIBRARY');
	await expect(sheet).toContainText('THEN ALL 12 UNREAD CHAPTERS DOWNLOAD.');
	// CANCEL changes nothing: still a preview, nothing queued.
	const before = queued().size;
	await sheet.getByRole('button', { name: 'CANCEL' }).click();
	await expect(sheet).toBeHidden();
	await expect(page.getByRole('button', { name: /ADD TO LIBRARY/ })).toBeVisible();
	expect(queued().size).toBe(before);

	await dl.locator('.lcs.inline').getByRole('button', { name: 'FIRST 10' }).click();
	await expect(sheet).toContainText('THEN ITS FIRST 10 UNREAD CHAPTERS DOWNLOAD.');
	await sheet.getByRole('button', { name: 'ADD AND DOWNLOAD' }).click();
	await expect(page).toHaveURL(/\/series\/\d+\?added=.*&queued=10/);
	await expect(
		page.getByRole('banner', { name: 'Series' }).locator('a.back .back-label')
	).toHaveText('SOURCES');
	await expect(page.locator('.band')).toContainText('12 CHAPTERS · 10 DOWNLOADING');
	expect(queued().size).toBe(before + 10);
	// UNDO still takes it back, its queue with it.
	await page.getByRole('button', { name: 'UNDO' }).click();
	await expect(page).toHaveURL(/\/downloads\/source\//);
	expect(queued().size).toBe(before);
	expect(dialogs).toEqual([]);
});

test('DOWNLOAD’s ? opens 03’s In short, landing at ADD, DOWNLOAD, FOLLOW (doc/HELP.md)', async ({
	page
}) => {
	await page.goto(`/series/${ids.linden}`);
	await page.getByRole('button', { name: 'Help: downloading' }).click();
	const sheet = page.getByRole('dialog', { name: 'Help' });
	await expect(sheet).toContainText('HELP · 03 — FINDING AND DOWNLOADING');
	await expect(sheet).toContainText('OPENS AT 03 — ADD, DOWNLOAD, FOLLOW');
	await sheet.getByRole('button', { name: 'Close' }).click();
	await expect(sheet).toBeHidden();
});

test('FOLLOW turns accent, offers FOLLOWED, and comes off again', async ({ page }) => {
	await page.goto(`/series/${ids.linden}`);
	await page.locator('.dl-row .lcs.inline').getByRole('button', { name: 'FOLLOW' }).click();
	const following = page
		.locator('.dl-row .lcs.inline')
		.getByRole('button', { name: 'FOLLOWING ✓' });
	await expect(following).toBeVisible();
	await expect(following).toHaveClass(/acc/);
	await page.goto('/?shelf=all&followed=1');
	await expect(page.locator('.grid .tile')).toHaveCount(1);
	// What FOLLOW then queues, the app's ten-minute step decides: engine-backend-db.spec.ts.
	await page.goto(`/series/${ids.linden}`);
	await page.locator('.dl-row .lcs.inline').getByRole('button', { name: 'FOLLOWING ✓' }).click();
	await expect(
		page.locator('.dl-row .lcs.inline').getByRole('button', { name: 'FOLLOW', exact: true })
	).toBeVisible();
});

test('REFRESH asks the source once, adds what is new, and downloads nothing', async ({ page }) => {
	await page.goto(`/series/${ids.linden}`);
	const refresh = page.locator('.dl-row .lcs.inline').getByRole('button', { name: 'REFRESH' });
	await expect(refresh).toBeVisible();
	// The source lists exactly what the library has: a look that found nothing still says so.
	await refresh.click();
	await expect(page.locator('.band')).toContainText('NOTHING NEW');
	await expect(page.locator('.band')).toContainText('THE SOURCE LISTS NOTHING NEW');

	// A 31st chapter at the source: the refresh makes it an entry and queues nothing.
	grow = true;
	await page.locator('.dl-row .lcs.inline').getByRole('button', { name: 'REFRESH' }).click();
	await expect(page.locator('.band')).toContainText('1 NEW CHAPTER');
	await expect(page.locator('.band')).toContainText('NOTHING DOWNLOADED');
	const db = new Database(dbPath, { readonly: true });
	const added = db
		.prepare(
			`SELECT id, label, available FROM entries WHERE series_id = ? AND source_url = '/c/31'`
		)
		.get(ids.linden) as { id: number; label: string; available: number } | undefined;
	const queuedNew = added
		? (
				db.prepare(`SELECT COUNT(*) AS n FROM download_queue WHERE entry_id = ?`).get(added.id) as {
					n: number;
				}
			).n
		: -1;
	db.close();
	expect(added).toMatchObject({ label: 'Ch. 31', available: 0 });
	expect(queuedNew).toBe(0);
	// In the list it is, read from the screen as well as the database.
	await expect(page.locator(`#entry-${added!.id}`)).toBeVisible();
	grow = false;
});

test('REFRESH in the bulk bar asks the selection’s sources once, and downloads nothing', async ({
	page
}) => {
	await page.goto('/?sort=title');
	await page.getByRole('button', { name: 'SELECT', exact: true }).click();
	const tile = (title: string) => page.locator('.grid .tile', { hasText: title });
	await tile('Lindenborough Heir').click();
	// A book with no source: skipped and counted, not refused.
	await tile('Hoshi no Umi no Tabibito').click();
	await expect(page.getByText('2 SELECTED')).toBeVisible();

	const refresh = page.getByRole('toolbar').getByRole('button', { name: 'REFRESH' });
	const band = page.locator('.refresh-band');
	await refresh.click();
	// One source asked (it lists exactly what the library has), one item skipped.
	await expect(band).toContainText('1 ASKED · 0 FOUND SOMETHING');
	await expect(band).toContainText('ALL ANSWERED');
	await expect(band).toContainText('1 SKIPPED');

	// A 32nd chapter at the source: the next run makes it an entry, and queues nothing.
	grow32 = true;
	const queuedBefore = queued().size;
	await refresh.click();
	await expect(band).toContainText('1 ASKED · 1 FOUND SOMETHING');
	const db = new Database(dbPath, { readonly: true });
	const ch32 = db
		.prepare(`SELECT label FROM entries WHERE series_id = ? AND label = 'Ch. 32'`)
		.get(ids.linden) as { label: string } | undefined;
	db.close();
	expect(ch32).toMatchObject({ label: 'Ch. 32' });
	// A look, not a fetch: FOLLOW stays the only thing that queues.
	expect(queued().size).toBe(queuedBefore);
	grow32 = false;

	// A source that doesn't answer is one failure among the run, and the band says which.
	down = true;
	await refresh.click();
	await expect(band).toContainText('1 FAILED · LINDENBOROUGH HEIR');
	down = false;
});

test('the live stream gives a version, and nothing of a hidden series', async ({ page }) => {
	await page.goto('/downloads');
	const first = await page.evaluate(
		() =>
			new Promise<{ version: string; downloading: { chapterId: number } | null }>((res) => {
				const es = new EventSource('/api/downloads/events');
				es.onmessage = (e) => {
					es.close();
					res(JSON.parse(e.data));
				};
			})
	);
	// Paused: nothing downloading, and the version says so.
	expect(first.downloading).toBeNull();
	expect(first.version).toMatch(/^stop\|/);
	expect(first.version).not.toContain(String(hiddenCh[2]));
});

test('PAUSE and RESUME: RESUME is the accent cell while paused (state 9)', async ({ page }) => {
	await page.goto('/downloads');
	const resume = page.getByRole('button', { name: 'RESUME' });
	await expect(resume).toBeVisible();
	await expect(page.locator('.band.info')).toContainText('PAUSED ·');
	await resume.click();
	await expect(page.getByRole('button', { name: 'PAUSE' })).toBeVisible();
	await page.getByRole('button', { name: 'PAUSE' }).click();
	await expect(page.getByRole('button', { name: 'RESUME' })).toBeVisible();
});

/**
 * The band of a download in progress: NEW → is its end cell, the band's whole
 * height, as the import band's LOG → is (tests/closed-blocks.e2e.ts). A chapter
 * has a band for a wide screen and one for a phone, an episode one of its own in
 * its own lane. The engine's answer is held, so both stay in progress for as long
 * as they are read.
 */
test('a download in progress: NEW → is its band’s end cell, wide, on a phone, and in the episode lane', async ({
	page
}) => {
	test.setTimeout(60_000);
	const db = new Database(dbPath);
	const before = db.prepare(`SELECT * FROM download_queue ORDER BY position`).all() as Record<
		string,
		unknown
	>[];
	const root = (db.prepare(`SELECT id FROM roots WHERE name = 'Library'`).get() as { id: number })
		.id;
	// An episode from an anime source, beside the chapters already queued.
	db.prepare(
		`INSERT INTO engine_extensions (pkg, name, kind, version_code, version_name, lib, handle, installed_at, updated_at)
		VALUES ('e2e.anime', 'Anime Source', 'anime', 1, '14.1', '14', ?, 0, 0)`
	).run('e2e.anime'.padEnd(64, '0'));
	db.prepare(
		`INSERT INTO engine_sources (id, pkg, name, lang, base_url) VALUES ('333', 'e2e.anime', 'Anime Source', 'en', 'https://example.org')`
	).run();
	const anime = Number(
		db
			.prepare(
				`INSERT INTO series (root_id, title, kind, source, hue, added_at, indexed_at, origin_key, in_library)
				VALUES (?, 'Held Show', 'anime', 'aniyomi', 210, 0, 0, 'aniyomi:333:/held', 1)`
			)
			.run(root).lastInsertRowid
	);
	const episode = Number(
		db
			.prepare(
				`INSERT INTO entries (series_id, position, label, episode_number, added_at, file, bytes, page_count, available, source_url)
				VALUES (?, 7, 'Episode 7', 7, 0, '', 0, 0, 0, '/held/7')`
			)
			.run(anime).lastInsertRowid
	);
	db.prepare(
		`INSERT INTO download_queue (entry_id, series_id, position, state, tries, queued_at) VALUES (?, ?, 99, 'queued', 0, 0)`
	).run(episode, anime);
	// The hidden series' chapters share the source and would go first, and the page
	// says nothing of a hidden download.
	db.prepare(`DELETE FROM download_queue WHERE series_id = ?`).run(ids.hidden);
	const held = { answers: [] as (() => void)[], asked: new Set<string>() };
	holding = held;
	try {
		await page.goto('/downloads');
		await page.getByRole('button', { name: 'RESUME' }).click();
		await expect(page.getByRole('button', { name: 'PAUSE' })).toBeVisible();
		await expect
			.poll(() => [...held.asked].sort(), { timeout: 20_000 })
			.toEqual(['getPageList', 'getVideoList']);

		const chapter = 'DOWNLOADING · LINDENBOROUGH HEIR';
		for (const [name, width, height, where, words] of [
			['wide', 800, 1280, '.long', chapter],
			['phone', 412, 839, '.short', chapter],
			['episode, wide', 800, 1280, '', 'DOWNLOADING · HELD SHOW · EP. 7'],
			['episode, phone', 412, 839, '', 'DOWNLOADING · HELD SHOW · EP. 7']
		] as const) {
			await page.setViewportSize({ width, height });
			await page.goto('/downloads');
			const band = page
				.locator(where ? `.downloads ${where}` : '.downloads')
				.getByRole('status')
				.filter({ hasText: words });
			await expect(band, name).toBeVisible();
			// The other width's band of the chapter is in the page and not drawn.
			if (where)
				await expect(
					page
						.locator(`.downloads ${where === '.long' ? '.short' : '.long'}`)
						.getByRole('status', { includeHidden: true })
				).toBeHidden();
			const cell = band.getByRole('link', { name: 'NEW →', exact: true });
			await expect(cell, name).toHaveAttribute('href', '/?shelf=new');
			const at = await cell.evaluate((n) => {
				const band = n.closest('[role="status"]')!;
				const box = (e: Element) => {
					const r = e.getBoundingClientRect();
					return { top: r.top, right: r.right, bottom: r.bottom, height: r.height };
				};
				const probe = document.createElement('i');
				probe.style.cssText =
					'position:absolute;display:block;height:var(--hit-min);color:var(--accent)';
				n.appendChild(probe);
				const out = {
					cell: box(n),
					band: box(band),
					rule: getComputedStyle(band).borderBottomWidth,
					left: getComputedStyle(n).borderLeftWidth,
					ground: getComputedStyle(n).backgroundColor,
					accent: getComputedStyle(probe).color,
					hit: probe.getBoundingClientRect().height
				};
				probe.remove();
				return out;
			});
			// Its hairline against the band's column, the band's whole height above
			// the band's own rule, and out to its edge.
			expect(at.left, name).toBe('1px');
			expect(at.rule, name).toBe('1px');
			expect(at.cell.height, name).toBeGreaterThanOrEqual(at.hit);
			expect(at.cell.top, name).toBeCloseTo(at.band.top, 1);
			expect(at.cell.bottom, name).toBeCloseTo(at.band.bottom - 1, 1);
			expect(at.cell.right, name).toBeCloseTo(at.band.right, 1);
			expect(at.ground, name).toBe(at.accent);
		}
		// Still the same download: nothing was asked again while it was read.
		expect(held.answers.length).toBe(2);
		await page.getByRole('button', { name: 'PAUSE' }).click();
		await expect(page.getByRole('button', { name: 'RESUME' })).toBeVisible();
	} finally {
		// Paused first, whatever failed above, so letting the answers go starts nothing else.
		db.prepare(
			`INSERT INTO settings (key, value) VALUES ('downloads_paused_at', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`
		).run(String(Date.now()));
		holding = null;
		for (const answer of held.answers) answer();
		// Each lane writes its failure once its answer is in; then the queue is put back.
		await expect
			.poll(
				() =>
					(
						db
							.prepare(`SELECT COUNT(*) AS n FROM download_queue WHERE state = 'downloading'`)
							.get() as { n: number }
					).n,
				{ timeout: 20_000 }
			)
			.toBe(0);
		db.transaction(() => {
			db.prepare(`DELETE FROM download_queue`).run();
			for (const row of before) {
				const cols = Object.keys(row);
				db.prepare(
					`INSERT INTO download_queue (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`
				).run(...cols.map((c) => row[c]));
			}
			db.prepare(`DELETE FROM series WHERE id = ?`).run(anime);
			db.prepare(`DELETE FROM engine_sources WHERE pkg = 'e2e.anime'`).run();
			db.prepare(`DELETE FROM engine_extensions WHERE pkg = 'e2e.anime'`).run();
		})();
		db.close();
	}
});

/**
 * What a held episode waits on, and why one failed (doc/DOWNLOADS.md, "The
 * queue"): a row marked for room says NO ROOM · WAITS FOR the size its lane
 * wrote where it would say QUEUED, and a phone keeps NO ROOM and the size so the
 * title keeps its room; a way of sending video a tab doesn't keep yet says its
 * reason on the FAILED line. Seeded as the lanes leave such rows (the queue is
 * paused, so no lane touches them), and put back after.
 */
test('an opened group says NO ROOM · WAITS FOR a size, shorter on a phone, and FAILED says why a tab keeps no such video', async ({
	page
}) => {
	const db = new Database(dbPath);
	const before = db.prepare(`SELECT * FROM download_queue ORDER BY position`).all() as Record<
		string,
		unknown
	>[];
	const root = (db.prepare(`SELECT id FROM roots WHERE name = 'Library'`).get() as { id: number })
		.id;
	db.prepare(
		`INSERT INTO engine_extensions (pkg, name, kind, version_code, version_name, lib, handle, installed_at, updated_at)
		VALUES ('e2e.wait', 'Waiting Source', 'anime', 1, '14.1', '14', ?, 0, 0)`
	).run('e2e.wait'.padEnd(64, '0'));
	db.prepare(
		`INSERT INTO engine_sources (id, pkg, name, lang, base_url) VALUES ('444', 'e2e.wait', 'Waiting Source', 'en', 'https://example.org')`
	).run();
	const show = Number(
		db
			.prepare(
				`INSERT INTO series (root_id, title, kind, source, hue, added_at, indexed_at, origin_key, in_library)
				VALUES (?, 'Tidewait Show', 'anime', 'aniyomi', 140, 0, 0, 'aniyomi:444:/tidewait', 1)`
			)
			.run(root).lastInsertRowid
	);
	const episode = (n: number) =>
		Number(
			db
				.prepare(
					`INSERT INTO entries (series_id, position, label, episode_number, added_at, file, bytes, page_count, available, source_url)
					VALUES (?, ?, ?, ?, 0, '', 0, 0, 0, ?)`
				)
				.run(show, n, `Episode ${n}`, n, `/tidewait/${n}`).lastInsertRowid
		);
	const [waiting, refused] = [episode(8), episode(9)];
	// What laneHasRoom leaves on the lane's marked row, and what the episode
	// lane's try settles as for an HLS of MPEG-TS segments in a tab.
	db.prepare(
		`INSERT INTO download_queue (entry_id, series_id, position, state, tries, failure, error, queued_at)
		VALUES (?, ?, 97, 'queued', 0, 'full', '1200000000', 0)`
	).run(waiting, show);
	db.prepare(
		`INSERT INTO download_queue (entry_id, series_id, position, state, tries, failure, error, queued_at)
		VALUES (?, ?, 98, 'failed', 1, 'not-yet', ?, 0)`
	).run(refused, show, 'Not kept in a tab yet: an HLS of MPEG-TS segments isn’t kept in a tab yet');
	try {
		const measured: Record<string, unknown>[] = [];
		for (const [width, lang, words, gone] of [
			[800, 'en', 'NO ROOM · WAITS FOR 1.2 GB', 'NO ROOM · 1.2 GB'],
			[600, 'en', 'NO ROOM · WAITS FOR 1.2 GB', 'NO ROOM · 1.2 GB'],
			[412, 'en', 'NO ROOM · 1.2 GB', 'NO ROOM · WAITS FOR 1.2 GB'],
			[360, 'en', 'NO ROOM · 1.2 GB', 'NO ROOM · WAITS FOR 1.2 GB'],
			[600, 'pt-BR', 'SEM ESPAÇO · AGUARDA 1,2 GB', 'SEM ESPAÇO · 1,2 GB'],
			[360, 'pt-BR', 'SEM ESPAÇO · 1,2 GB', 'SEM ESPAÇO · AGUARDA 1,2 GB']
		] as const) {
			await page.context().addCookies([{ name: 'tsundoku_lang', value: lang, url: world.base }]);
			await page.setViewportSize({ width, height: 900 });
			await page.goto(`/downloads?open=${show}`);
			const group = queueGroups(page).filter({ hasText: 'Tidewait Show' });
			await expect(group).toHaveClass(/open/);
			// The failed one is the FAILED section's, not the group's: one row.
			const row = group.locator('.g-ch');
			await expect(row).toHaveCount(1);
			await expect(row.locator('.c-t')).toHaveText('Episode 8');
			await expect(row.locator('.c-s'), `${width}`).toContainText(words);
			await expect(row.locator('.c-s').getByText(words, { exact: true })).toBeVisible();
			await expect(row.locator('.c-s').getByText(gone, { exact: true })).toBeHidden();
			const at = await row.evaluate((r) => {
				const box = (e: Element) => {
					const b = e.getBoundingClientRect();
					return { left: b.left, right: b.right, width: b.width };
				};
				const t = r.querySelector('.c-t') as HTMLElement;
				return {
					row: box(r),
					title: box(t),
					status: box(r.querySelector('.c-s')!),
					cut: t.scrollWidth > t.clientWidth,
					height: r.getBoundingClientRect().height
				};
			});
			measured.push({ width, lang, ...at });
			// On one line, inside the row, and the title whole beside it.
			expect(at.height, `${width}`).toBe(44);
			expect(at.status.right, `${width}`).toBeLessThanOrEqual(at.row.right + 0.5);
			expect(at.cut, `${width}`).toBe(false);
		}
		console.log(`measured: ${JSON.stringify(measured)}`);

		// FAILED says the reason, and may take a second line: the server's English,
		// upper-cased, in either language (doc/I18N.md), as the host's line is.
		const failed = page.locator('.fail', { hasText: 'Tidewait Show' });
		// An episode named by its episode number, as its group's rows are.
		await expect(failed.locator('.f-t')).toHaveText('Tidewait Show · Episódio 9');
		await expect(failed.locator('.f-m')).toHaveText(
			'FALHOU · AN HLS OF MPEG-TS SEGMENTS ISN’T KEPT IN A TAB YET · 1 TENTATIVA'
		);
		await page.context().addCookies([{ name: 'tsundoku_lang', value: 'en', url: world.base }]);
		await page.goto('/downloads');
		await expect(failed.locator('.f-t')).toHaveText('Tidewait Show · Episode 9');
		await expect(failed.locator('.f-m')).toHaveText(
			'FAILED · AN HLS OF MPEG-TS SEGMENTS ISN’T KEPT IN A TAB YET · 1 TRY'
		);
		await expect(failed.locator('.f-m')).toHaveClass(/said/);
	} finally {
		db.transaction(() => {
			db.prepare(`DELETE FROM download_queue`).run();
			for (const row of before) {
				const cols = Object.keys(row);
				db.prepare(
					`INSERT INTO download_queue (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`
				).run(...cols.map((c) => row[c]));
			}
			db.prepare(`DELETE FROM series WHERE id = ?`).run(show);
			db.prepare(`DELETE FROM engine_sources WHERE pkg = 'e2e.wait'`).run();
			db.prepare(`DELETE FROM engine_extensions WHERE pkg = 'e2e.wait'`).run();
		})();
		db.close();
	}
});

test('a server’s book kept offline is listed with nothing else queued, and NOTHING QUEUED is not drawn beside it', async ({
	page
}) => {
	const db = new Database(dbPath);
	const before = db.prepare(`SELECT * FROM download_queue ORDER BY position`).all() as Record<
		string,
		unknown
	>[];
	const root = (db.prepare(`SELECT id FROM roots WHERE name = 'Library'`).get() as { id: number })
		.id;
	// A series of a server (its key `opds:`, doc/OPDS.md) with one book waiting.
	// Its next try is far off, so the book lane never takes it to an address
	// nothing answers at, and it stays QUEUED for the case.
	const shelf = Number(
		db
			.prepare(
				`INSERT INTO series (root_id, title, kind, source, hue, added_at, indexed_at, origin_key, in_library)
				VALUES (?, 'Lamplit Shelf', 'manga', 'opds', 40, 0, 0, 'opds:http://127.0.0.1:9/opds#lamplit', 1)`
			)
			.run(root).lastInsertRowid
	);
	const book = Number(
		db
			.prepare(
				`INSERT INTO entries (series_id, position, label, title, added_at, file, bytes, page_count, available, source_url)
				VALUES (?, 1, 'Vol. 1', 'Lamplit Shelf Vol. 1', 0, '', 0, 0, 0, '/opds/book/1')`
			)
			.run(shelf).lastInsertRowid
	);
	try {
		db.transaction(() => {
			db.prepare(`DELETE FROM download_queue`).run();
			db.prepare(
				`INSERT INTO download_queue (entry_id, series_id, position, state, tries, failure, error, queued_at, next_at)
				VALUES (?, ?, 1, 'queued', 0, '', '', 0, ?)`
			).run(book, shelf, Date.now() + 3_600_000);
		})();
		await page.context().addCookies([{ name: 'tsundoku_lang', value: 'en', url: world.base }]);
		await page.goto('/downloads');
		const kept = page.locator('.groups.kept > .group');
		await expect(kept).toHaveCount(1);
		await expect(kept.locator('.g-t')).toHaveText('Lamplit Shelf');
		await expect(page.getByText(/^01 — KEPT OFFLINE$/)).toBeVisible();
		// The chapters' queue is empty, yet a book waits: no NOTHING QUEUED.
		await expect(page.locator('.empty')).toHaveCount(0);

		// The book gone too, the screen is empty and says so: the block the case
		// looks for is there to be drawn.
		db.prepare(`DELETE FROM download_queue WHERE entry_id = ?`).run(book);
		await page.goto('/downloads');
		await expect(page.locator('.groups.kept')).toHaveCount(0);
		await expect(page.locator('.empty')).toHaveCount(1);
	} finally {
		db.transaction(() => {
			db.prepare(`DELETE FROM download_queue`).run();
			for (const row of before) {
				const cols = Object.keys(row);
				db.prepare(
					`INSERT INTO download_queue (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`
				).run(...cols.map((c) => row[c]));
			}
			db.prepare(`DELETE FROM series WHERE id = ?`).run(shelf);
		})();
		db.close();
	}
});

/**
 * A server's book too big for the room downloads may use (doc/OPDS.md, "Kept
 * offline"): this world is a computer's, so every screen names the disk. Its
 * row on /downloads says so in full from 600 px up and TOO BIG alone below,
 * measured on one line with the title whole, and the book's own page says the
 * disk in its heading and its free line. The tab's words are the domain case's.
 */
test('a server’s book too big names the disk on /downloads, TOO BIG alone on a phone, and on its own page', async ({
	page
}) => {
	const db = new Database(dbPath);
	const before = db.prepare(`SELECT * FROM download_queue ORDER BY position`).all() as Record<
		string,
		unknown
	>[];
	const root = (db.prepare(`SELECT id FROM roots WHERE name = 'Library'`).get() as { id: number })
		.id;
	const shelf = Number(
		db
			.prepare(
				`INSERT INTO series (root_id, title, kind, source, hue, added_at, indexed_at, origin_key, in_library)
				VALUES (?, 'Cinder Atlas', 'manga', 'opds', 20, 0, 0, 'opds:http://127.0.0.1:9/opds#cinder', 1)`
			)
			.run(root).lastInsertRowid
	);
	const book = (n: number) =>
		Number(
			db
				.prepare(
					`INSERT INTO entries (series_id, position, label, title, added_at, file, bytes, page_count, available, source_url)
					VALUES (?, ?, ?, ?, 0, '', 0, 0, 0, ?)`
				)
				.run(shelf, n, `Vol. ${n}`, `Cinder Atlas Vol. ${n}`, `/opds/book/${n}`).lastInsertRowid
		);
	const [big, next] = [book(1), book(2)];
	// One file of a known size, as the feed said it: the page's heading names it.
	db.prepare(`INSERT INTO opds_books (entry_id, files, seen_at) VALUES (?, ?, 0)`).run(
		big,
		JSON.stringify([
			{ href: '/opds/book/1.cbz', type: 'application/zip', format: 'cbz', size: 1_200_000_000 }
		])
	);
	try {
		db.transaction(() => {
			db.prepare(`DELETE FROM download_queue`).run();
			// What the keep lane leaves of a book bigger than the room: failed for good.
			db.prepare(
				`INSERT INTO download_queue (entry_id, series_id, position, state, tries, failure, error, queued_at)
				VALUES (?, ?, 1, 'failed', 1, 'too-big', '', 0)`
			).run(big, shelf);
			// And the next one waiting, its try far off, so the lane never takes it.
			db.prepare(
				`INSERT INTO download_queue (entry_id, series_id, position, state, tries, failure, error, queued_at, next_at)
				VALUES (?, ?, 2, 'queued', 0, '', '', 0, ?)`
			).run(next, shelf, Date.now() + 3_600_000);
		})();
		const measured: Record<string, unknown>[] = [];
		const disk = {
			en: 'TOO BIG FOR THE ROOM LEFT ON THE DISK',
			'pt-BR': 'GRANDE DEMAIS PARA O ESPAÇO LIVRE NO DISCO'
		};
		const short = { en: 'TOO BIG', 'pt-BR': 'GRANDE DEMAIS' };
		for (const lang of ['en', 'pt-BR'] as const)
			for (const width of [800, 600, 412, 360]) {
				const [words, gone] = width >= 600 ? [disk[lang], short[lang]] : [short[lang], disk[lang]];
				await page.context().addCookies([{ name: 'tsundoku_lang', value: lang, url: world.base }]);
				await page.setViewportSize({ width, height: 900 });
				await page.goto(`/downloads?open=${shelf}`);
				const group = page.locator('.groups.kept > .group').filter({ hasText: 'Cinder Atlas' });
				await expect(group.locator('.g-ch')).toHaveCount(2);
				const row = group.locator('.g-ch').filter({ hasText: 'Cinder Atlas Vol. 1' });
				await expect(
					row.locator('.c-s').getByText(words, { exact: true }),
					`${lang} ${width}`
				).toBeVisible();
				await expect(
					row.locator('.c-s').getByText(gone, { exact: true }),
					`${lang} ${width}`
				).toBeHidden();
				const at = await row.evaluate((r) => {
					const box = (e: Element) => {
						const b = e.getBoundingClientRect();
						return { left: b.left, right: b.right, width: b.width };
					};
					const t = r.querySelector('.c-t') as HTMLElement;
					return {
						row: box(r),
						title: box(t),
						status: box(r.querySelector('.c-s')!),
						cut: t.scrollWidth > t.clientWidth,
						height: r.getBoundingClientRect().height
					};
				});
				measured.push({ width, lang, ...at });
				// On one line, inside the row, and the title whole beside it.
				expect(at.height, `${lang} ${width}`).toBe(44);
				expect(at.status.right, `${lang} ${width}`).toBeLessThanOrEqual(at.row.right + 0.5);
				expect(at.cut, `${lang} ${width}`).toBe(false);
			}
		console.log(`measured: ${JSON.stringify(measured)}`);

		// The book's own page: the disk in its heading, with the file's size, and in
		// how much is left, a number the real disk gives.
		await page.setViewportSize({ width: 768, height: 1024 });
		for (const [lang, heading, free, kept] of [
			[
				'en',
				'Too big for the room left on the disk · 1.2 GB',
				/^ABOUT \d+([.,]\d)? [KMGT]?B LEFT ON THE DISK · NOTHING KEPT HALF-WAY$/,
				'SEE WHAT’S KEPT →'
			],
			[
				'pt-BR',
				'Grande demais para o espaço livre no disco · 1,2 GB',
				/^CERCA DE \d+(,\d)? [KMGT]?B LIVRES NO DISCO · NADA GUARDADO PELA METADE$/,
				'VER O QUE ESTÁ GUARDADO →'
			]
		] as const) {
			await page.context().addCookies([{ name: 'tsundoku_lang', value: lang, url: world.base }]);
			await page.goto(`/read/${big}/download`);
			await expect(page.locator('main h1'), lang).toHaveText(heading);
			await expect(page.locator('main .mono'), lang).toHaveText(free);
			await expect(page.getByRole('link', { name: kept })).toBeVisible();
		}
	} finally {
		await page.context().addCookies([{ name: 'tsundoku_lang', value: 'en', url: world.base }]);
		db.transaction(() => {
			db.prepare(`DELETE FROM download_queue`).run();
			for (const row of before) {
				const cols = Object.keys(row);
				db.prepare(
					`INSERT INTO download_queue (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`
				).run(...cols.map((c) => row[c]));
			}
			db.prepare(`DELETE FROM series WHERE id = ?`).run(shelf);
		})();
		db.close();
	}
});

/**
 * The series screen says what a queued row waits for, as the queue screen
 * does (doc/DOWNLOADS.md, "The series screen"): a chapter's and an episode's
 * row its lane marked for room, one with a size and one without, beside a
 * plain QUEUED. Each row keeps its height and its title whole, at a phone's
 * width and beside the series panel (a desktop's, with its sidebar, and the
 * TV's), where the words follow the row's own width. The queue is paused, so
 * no lane takes the rows, and it is put back after.
 */
test('the series screen’s rows say NO ROOM for a row waiting for room, and keep their titles whole on a phone', async ({
	page
}) => {
	test.setTimeout(240_000);
	const db = new Database(dbPath);
	const before = db.prepare(`SELECT * FROM download_queue ORDER BY position`).all() as Record<
		string,
		unknown
	>[];
	const root = (db.prepare(`SELECT id FROM roots WHERE name = 'Library'`).get() as { id: number })
		.id;
	db.prepare(
		`INSERT INTO engine_extensions (pkg, name, kind, version_code, version_name, lib, handle, installed_at, updated_at)
		VALUES ('e2e.room', 'Roomless Source', 'anime', 1, '14.1', '14', ?, 0, 0)`
	).run('e2e.room'.padEnd(64, '0'));
	db.prepare(
		`INSERT INTO engine_sources (id, pkg, name, lang, base_url) VALUES ('555', 'e2e.room', 'Roomless Source', 'en', 'https://example.org')`
	).run();
	const show = Number(
		db
			.prepare(
				`INSERT INTO series (root_id, title, kind, source, hue, added_at, indexed_at, origin_key, in_library)
				VALUES (?, 'Fullshore Show', 'anime', 'aniyomi', 60, 0, 0, 'aniyomi:555:/fullshore', 1)`
			)
			.run(root).lastInsertRowid
	);
	const episode = (n: number) =>
		Number(
			db
				.prepare(
					`INSERT INTO entries (series_id, position, label, episode_number, added_at, file, bytes, page_count, available, source_url)
					VALUES (?, ?, ?, ?, 0, '', 0, 0, 0, ?)`
				)
				.run(show, n, `Episode ${n}`, n, `/fullshore/${n}`).lastInsertRowid
		);
	const eps = [episode(1), episode(2), episode(3)];
	// What a lane leaves on the row it holds for room (roomNeeded writes the size
	// into `error`, or nothing where it knows none), and a plain queued row.
	const put = db.prepare(
		`INSERT INTO download_queue (entry_id, series_id, position, state, tries, failure, error, queued_at)
		VALUES (?, ?, ?, 'queued', 0, ?, ?, 0)`
	);
	db.transaction(() => {
		db.prepare(`DELETE FROM download_queue`).run();
		put.run(ch[12], ids.linden, 1, 'full', '1200000000');
		put.run(ch[13], ids.linden, 2, 'full', '');
		put.run(ch[15], ids.linden, 3, '', '');
		put.run(eps[0], show, 4, 'full', '1200000000');
		put.run(eps[1], show, 5, 'full', '');
		put.run(eps[2], show, 6, '', '');
	})();
	try {
		const measured: Record<string, unknown>[] = [];
		/**
		 * A row's boxes: its title, the status words it draws (the one of `.long`
		 * and `.short` that shows), whether the title is cut, and its height.
		 */
		const at = (row: import('@playwright/test').Locator, title: string, status: string) =>
			row.evaluate(
				(r, [title, status]) => {
					const box = (e: Element) => {
						const b = e.getBoundingClientRect();
						return { left: b.left, right: b.right, width: b.width };
					};
					const t = r.querySelector(title) as HTMLElement;
					const s = [...r.querySelectorAll(status)].find(
						(e) => e.getClientRects().length > 0
					) as HTMLElement;
					return {
						row: box(r),
						title: box(t),
						status: box(s),
						said: s.innerText,
						cut: t.scrollWidth > t.clientWidth,
						height: r.getBoundingClientRect().height
					};
				},
				[title, status] as const
			);
		type Words = readonly [sized: string, none: string, plain: string];
		/**
		 * Both lists as `p` draws them, each marked row measured against the
		 * plain QUEUED one beside it. With `words`, each row says them, and a
		 * marked row keeps its height, its status inside it and its title whole.
		 * Where even the plain row's title is cut (`cramped`), the marked row's
		 * title gives up only what its words take beyond the plain row's.
		 */
		const lists = async (
			p: Page,
			where: string,
			words?: { ep: Words; ch: Words },
			cramped = false
		) => {
			for (const [list, path, rows, words_] of [
				['episodes', `/series/${show}`, eps.map((id) => `#entry-${id}`), words?.ep],
				['chapters', `/series/${ids.linden}`, [12, 13, 15].map((n) => `#entry-${ch[n]}`), words?.ch]
			] as const) {
				await p.goto(path);
				const row = (i: number) => p.locator(`${rows[i]} .entry-btn`);
				const status = list === 'episodes' ? '.status .said' : '.status > span';
				await expect(row(2)).toBeVisible();
				if (words_)
					for (const i of [0, 1, 2])
						await expect
							.soft(row(i).locator(status).filter({ visible: true }), `${list} ${i} at ${where}`)
							.toHaveText(words_[i], { useInnerText: true });
				const plain = await at(row(2), '.text .t', status);
				measured.push({
					where,
					list,
					i: 2,
					said: plain.said,
					row: plain.row.width,
					title: plain.title.width,
					status: plain.status.width,
					cut: plain.cut
				});
				for (const i of [0, 1]) {
					const a = await at(row(i), '.text .t', status);
					measured.push({
						where,
						list,
						i,
						said: a.said,
						row: a.row.width,
						title: a.title.width,
						status: a.status.width,
						cut: a.cut
					});
					if (!words_) continue;
					expect.soft(a.height, `${list} ${i} at ${where}`).toBe(plain.height);
					expect
						.soft(a.status.right, `${list} ${i} at ${where}`)
						.toBeLessThanOrEqual(a.row.right + 0.5);
					if (cramped)
						expect
							.soft(
								Math.abs(a.title.width + a.status.width - plain.title.width - plain.status.width),
								`${list} ${i} at ${where}`
							)
							.toBeLessThanOrEqual(1);
					else expect.soft(a.cut, `${list} ${i} at ${where}`).toBe(false);
				}
			}
		};
		const lang = async (p: Page, value: string) =>
			p.context().addCookies([{ name: 'tsundoku_lang', value, url: world.base }]);
		const EN = {
			long: 'NO ROOM · WAITS FOR 1.2 GB',
			mid: 'NO ROOM · 1.2 GB',
			none: 'NO ROOM',
			plain: 'QUEUED'
		};
		const PT = {
			long: 'SEM ESPAÇO · AGUARDA 1,2 GB',
			mid: 'SEM ESPAÇO · 1,2 GB',
			none: 'SEM ESPAÇO',
			plain: 'NA FILA'
		};
		// One column, a touch screen's: from 600 px the long words, below it the
		// episode keeps the size and the chapter (its ↓ cell beside it) says NO ROOM.
		for (const width of [800, 600, 412, 360])
			for (const [code, w] of [
				['en', EN],
				['pt-BR', PT]
			] as const) {
				await lang(page, code);
				await page.setViewportSize({ width, height: 900 });
				await lists(page, `${width} ${code}`, {
					ep: [width < 600 ? w.mid : w.long, w.none, w.plain],
					ch: [width < 600 ? w.none : w.long, w.none, w.plain]
				});
			}
		// Two columns: the list beside the panel, with the sidebar on a desktop,
		// so the row is narrower than the screen says: 1280's list is 592 px,
		// 1200's 512, 1100's 412, 1024's 336 (where even QUEUED cuts the title),
		// the TV's 480.
		const cookies = await page.context().cookies();
		const opened: { close(): Promise<void> }[] = [];
		try {
			for (const width of [1024, 1100, 1200, 1280]) {
				const ctx = await page
					.context()
					.browser()!
					.newContext({
						viewport: { width, height: 900 },
						isMobile: false,
						hasTouch: false,
						baseURL: world.base,
						storageState: { cookies, origins: [] }
					});
				opened.push(ctx);
				const p = await ctx.newPage();
				for (const [code, w] of [
					['en', EN],
					['pt-BR', PT]
				] as const) {
					await lang(p, code);
					await p.goto(`/series/${show}`);
					expect(
						await p.evaluate(() => getComputedStyle(document.querySelector('.sidebar')!).display),
						`the sidebar at ${width}`
					).not.toBe('none');
					const sized = width >= 1280 ? w.long : width >= 1200 ? w.mid : w.none;
					await lists(
						p,
						`desktop ${width} ${code}`,
						{ ep: [sized, w.none, w.plain], ch: [sized, w.none, w.plain] },
						width === 1024
					);
				}
			}
			// The TV (doc/TV.md): 960x540, no pointer, as the tv project launches it.
			const tv = await chromium.launch({
				args: [...HOST_ARGS, '--blink-settings=availablePointerTypes=none,availableHoverTypes=none']
			});
			opened.push(tv);
			const p = await (
				await tv.newContext({
					// The runner gives every context the project's own (a touch
					// tablet's), which would make the pointer coarse again.
					viewport: { width: 960, height: 540 },
					deviceScaleFactor: 1,
					isMobile: false,
					hasTouch: false,
					baseURL: world.base,
					storageState: { cookies, origins: [] }
				})
			).newPage();
			for (const [code, w] of [
				['en', EN],
				['pt-BR', PT]
			] as const) {
				await lang(p, code);
				await p.goto(`/series/${show}`);
				expect(await p.evaluate(() => matchMedia('(pointer: none)').matches), 'the TV').toBe(true);
				await lists(p, `tv 960 ${code}`, {
					ep: [w.none, w.none, w.plain],
					ch: [w.none, w.none, w.plain]
				});
			}
		} finally {
			for (const o of opened) await o.close();
		}
		console.log(`measured: ${JSON.stringify(measured)}`);
	} finally {
		db.transaction(() => {
			db.prepare(`DELETE FROM download_queue`).run();
			for (const row of before) {
				const cols = Object.keys(row);
				db.prepare(
					`INSERT INTO download_queue (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`
				).run(...cols.map((c) => row[c]));
			}
			db.prepare(`DELETE FROM series WHERE id = ?`).run(show);
			db.prepare(`DELETE FROM engine_sources WHERE pkg = 'e2e.room'`).run();
			db.prepare(`DELETE FROM engine_extensions WHERE pkg = 'e2e.room'`).run();
		})();
		db.close();
	}
});

// Last: once the engine stops answering, the screens say so.
test('the engine not answering keeps the row, dimmed, and says so (state 5)', async ({ page }) => {
	down = true;
	// A call that fails is what marks the engine down.
	await page.goto(`/downloads/source/${SIDE}`);
	await page.goto(`/series/${ids.linden}`);
	const dl = page.locator('.dl-row');
	await expect(dl.locator('.lk-b')).toContainText(
		'○ NOT ANSWERING · THE EXTENSION ENGINE ON THE WORKSTATION'
	);
	await expect(dl.locator('.lcs.inline .lc.dim')).toHaveCount(2);
	await expect(dl.locator('.lcs.inline .lc').first()).toHaveCSS('opacity', '0.35');
});
