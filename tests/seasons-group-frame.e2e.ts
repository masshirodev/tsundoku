import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { rmSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Page } from '@playwright/test';
import Database from 'better-sqlite3';
import { expect, test } from './fixtures';
import { E2E_TOKEN } from '../playwright.config';

/**
 * GROUP AS ONE SHOW's sheet, measured (doc/WORKS.md, "Per-season
 * sources"). The measurements below are the design's and the design system's
 * `wk.css`: the AS row's two answers, NAME without its
 * season marker, SEASONS' order, the numbered rows (52px number cell, 34px
 * cover), the explanation and the merge foot. They are hand-pinned from
 * `design-tools/extract-spec.mjs`'s summary and `wk.css` rather than run
 * through the generator, which would write `@playwright/test` back into
 * the frame (doc/TESTING.md, "Regenerating the frame spec").
 *
 * The sheet's cases run once, in `tablet-landscape`, the design's 1280x800;
 * the other device projects skip them. The merged show's series screen
 * (doc/ANIME.md, "A merged show's screen") runs on every device project, at
 * each one's own viewport, since its list and panel stack differently on each.
 * It seeds a database of its own (one per project's worker) and serves the
 * build on a free port, like the Works frames, because it selects and merges
 * anime the seed has none of and must not leave a show behind for anyone else.
 */
test.describe.configure({ mode: 'serial', timeout: 60_000 });

const PORT = await new Promise<number>((resolve, reject) => {
	const probe = createServer();
	probe.once('error', reject);
	probe.listen(0, '127.0.0.1', () => {
		const { port } = probe.address() as AddressInfo;
		probe.close(() => resolve(port));
	});
});
const base = `http://localhost:${PORT}`;
const dbPath = join(tmpdir(), `tsundoku-e2e-seasons-frame-${process.pid}.sqlite`);
const wipe = () => {
	for (const suffix of ['', '-wal', '-shm']) rmSync(dbPath + suffix, { force: true });
};
let server: ChildProcess | null = null;
const SEASONS = ["Frieren: Beyond Journey's End", "Frieren: Beyond Journey's End Season 2"];

test.use({ baseURL: base });

test.beforeAll(async () => {
	test.setTimeout(120_000);
	wipe();
	execFileSync(process.execPath, ['--experimental-strip-types', 'scripts/seed.ts'], {
		env: { ...process.env, DATABASE_PATH: dbPath, NODE_NO_WARNINGS: '1' },
		stdio: 'pipe'
	});
	seedAnime();
	server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort'], {
		env: {
			...process.env,
			DATABASE_PATH: dbPath,
			TSUNDOKU_TOKEN: E2E_TOKEN,
			TSUNDOKU_ANILIST: 'off',
			LIBRARY_ROOT: join(tmpdir(), `tsundoku-e2e-seasons-frame-empty-${process.pid}`),
			TSUNDOKU_HOME: join(tmpdir(), `tsundoku-e2e-seasons-frame-home-${process.pid}`)
		},
		stdio: 'ignore'
	});
	let up = false;
	for (let i = 0; i < 120 && !up; i++) {
		try {
			up = (await fetch(`${base}/`, { redirect: 'manual' })).status > 0;
		} catch {
			await new Promise((r) => setTimeout(r, 500));
		}
	}
	if (!up) throw new Error('the seasons frame preview never answered');
});

test.afterAll(() => {
	server?.kill();
	server = null;
	wipe();
});

function seedAnime() {
	const db = new Database(dbPath);
	const root = (db.prepare(`SELECT id FROM roots ORDER BY id LIMIT 1`).get() as { id: number }).id;
	const now = Date.UTC(2026, 10, 9);
	// The source a season's row names: `engine_sources.name` for the id in its
	// key, which is what the SOURCE row shows (source-facts' `sourceName`).
	db.prepare(
		`INSERT INTO engine_extensions (pkg, name, kind, version_code, version_name, lib, handle,
			installed_at, updated_at)
		VALUES ('e2e.aniyomi', 'Aniyomi', 'anime', 1, '1.0', 'aniyomi', 'e2e', ?, ?)`
	).run(now, now);
	db.prepare(
		`INSERT INTO engine_sources (id, pkg, name, lang, base_url)
		VALUES ('7', 'e2e.aniyomi', 'KICKASSANIME', 'en', 'https://example.test')`
	).run();
	SEASONS.forEach((title, i) => {
		const id = Number(
			db
				.prepare(
					`INSERT INTO series (root_id, title, kind, status, source, path, origin_key,
						source_url, added_at, indexed_at, in_library, hue)
					VALUES (?, ?, 'anime', 'completed', 'Kakkoi', '', ?, ?, ?, ?, 1, 160)`
				)
				.run(root, title, `aniyomi:7:/frieren-${i + 1}`, `https://example.test/f${i}`, now, now)
				.lastInsertRowid
		);
		db.prepare(`INSERT INTO anime_series (series_id, folder) VALUES (?, ?)`).run(
			id,
			`Anime/Frieren ${i + 1}`
		);
		// The design's own year, from the catalogue entry `season-links.ts` writes.
		db.prepare(
			`INSERT INTO series_season_links (series_id, season, part, via, linked_at, year, episodes)
			VALUES (?, 1, 1, 'list', ?, ?, 2)`
		).run(id, now, i === 0 ? 2023 : 2026);
		for (const n of [1, 2])
			db.prepare(
				`INSERT INTO entries (series_id, position, label, title, added_at, page_count, file,
					available, duration_s, season, episode_number, source_url, origin_source, read_at)
				VALUES (?, ?, ?, ?, ?, 0, '', ?, 1440, ?, ?, ?, '', ?)`
			).run(
				id,
				n,
				`Ep. ${n}`,
				`${title} ${n}`,
				now,
				// One episode on disk (HERE) and one watched (WATCHED): the design's line.
				n === 1 ? 1 : 0,
				i + 1,
				n,
				`https://example.test/f${i}/${n}`,
				n === 1 ? now : null
			);
	});
	seedShow(db, root, now);
	db.close();
}

/**
 * The merged show the series screen is measured on, made up: S1 watched
 * through, S2 being watched (three watched, the fourth part-way, three of six
 * on disk), and S3 streaming, two episodes of the twelve its catalogue entry
 * counts, and followed. Beside it, an anime of one season, which keeps the
 * screen it had.
 */
const SHOW = ['Harbor Lanterns', 'Harbor Lanterns Season 2', 'Harbor Lanterns Season 3'];
const SINGLE = 'Quiet Orchard';

function seedShow(db: Database.Database, root: number, now: number) {
	const plan = [
		{ title: SHOW[0], eps: 4, watched: 4, here: [] as number[], aired: 4 },
		{ title: SHOW[1], eps: 6, watched: 3, here: [1, 2, 5], aired: 6 },
		{ title: SHOW[2], eps: 2, watched: 0, here: [], aired: 12 },
		{ title: SINGLE, eps: 3, watched: 1, here: [1], aired: 3 }
	];
	plan.forEach((p, i) => {
		const id = Number(
			db
				.prepare(
					`INSERT INTO series (root_id, title, kind, status, source, path, origin_key,
						source_url, added_at, indexed_at, in_library, hue, followed_at)
					VALUES (?, ?, 'anime', 'ongoing', 'Kakkoi', ?, ?, ?, ?, ?, 1, 200, ?)`
				)
				.run(
					root,
					p.title,
					// A folder of its own: a merge names each file from the show's folder.
					`/e2e-library/Anime/Harbor ${i + 1}`,
					`aniyomi:7:/harbor-${i + 1}`,
					`https://example.test/harbor-${i + 1}`,
					now,
					now,
					i === 2 ? now : null
				).lastInsertRowid
		);
		db.prepare(`INSERT INTO anime_series (series_id, folder) VALUES (?, ?)`).run(
			id,
			`Anime/Harbor ${i + 1}`
		);
		db.prepare(
			`INSERT INTO series_season_links (series_id, season, part, via, linked_at, year, episodes)
			VALUES (?, 1, 1, 'list', ?, 2026, ?)`
		).run(id, now, p.aired);
		for (let n = 1; n <= p.eps; n++)
			db.prepare(
				`INSERT INTO entries (series_id, position, label, title, added_at, page_count, file,
					available, duration_s, season, episode_number, source_url, origin_source, read_at,
					last_position, last_opened_at)
				VALUES (?, ?, ?, ?, ?, 0, ?, ?, 1440, 1, ?, ?, '', ?, ?, ?)`
			).run(
				id,
				n,
				`Ep. ${n}`,
				`Episode ${n}`,
				now,
				p.here.includes(n) ? `${n}.mkv` : '',
				p.here.includes(n) ? 1 : 0,
				n,
				`https://example.test/harbor-${i + 1}/${n}`,
				n <= p.watched ? now : null,
				n === p.watched + 1 && i === 1 ? 600 : null,
				n === p.watched + 1 && i === 1 ? now + 1 : null
			);
	});
}

const sheetOf = (page: Page) => page.getByRole('dialog', { name: 'Group into a series' });

async function openShow(page: Page) {
	await page.goto('/?shelf=k:anime&sort=title');
	await page.getByRole('button', { name: 'SELECT', exact: true }).click();
	for (const title of SEASONS)
		await page
			.locator('.grid .tile')
			.filter({
				has: page.locator('.title', {
					hasText: new RegExp(`^${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`)
				})
			})
			.locator('.open')
			.click();
	await page.getByRole('button', { name: 'GROUP', exact: true }).click();
	const sheet = sheetOf(page);
	await expect(sheet).toBeVisible();
	// The sheet rises; measure once it has come to rest (doc/MOTION.md).
	await sheet.evaluate(async (el) => {
		await Promise.allSettled(el.getAnimations({ subtree: true }).map((a) => a.finished));
	});
	return sheet;
}

test.describe('the ONE SHOW sheet', () => {
	test.use({ viewport: { width: 1280, height: 800 } });
	// The design is drawn at tablet-landscape's 1280x800; the other device projects skip it.
	// eslint-disable-next-line no-empty-pattern -- Playwright needs the object pattern
	test.beforeEach(({}, testInfo) => {
		test.skip(
			testInfo.project.name !== 'tablet-landscape',
			'the group sheet frame is the design’s 1280x800'
		);
	});

	test('The ONE SHOW sheet: AS label, answers, NAME, SEASONS', async ({ page }) => {
		const sheet = await openShow(page);
		await expect(sheet.getByRole('radio', { name: /ONE SHOW/ })).toHaveAttribute(
			'aria-checked',
			'true'
		);
		await expect(sheet.getByRole('textbox', { name: 'Show name' })).toHaveValue(SEASONS[0]);
		await expect(sheet.locator('.sl.name-label')).toContainText('WITHOUT “SEASON 2”');

		const asLabel = await sheet.locator('.sl.as').evaluate((node) => {
			const cs = getComputedStyle(node);
			return {
				display: cs.display,
				justifyContent: cs.justifyContent,
				columnGap: cs.columnGap,
				padding: [cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft],
				font: [cs.fontSize, cs.fontWeight]
			};
		});
		expect(asLabel).toEqual({
			display: 'flex',
			justifyContent: 'space-between',
			columnGap: '12px',
			padding: ['18px', '24px', '10px', '24px'],
			font: ['13px', '500']
		});

		// Two answers, equal cells, the design's tall 64px.
		const answers = sheet.locator('.seg.answers');
		const tracks = (
			(await answers.evaluate((node) => getComputedStyle(node).gridTemplateColumns)) as string
		).split(' ');
		expect(tracks).toHaveLength(2);
		expect(parseFloat(tracks[1])).toBeCloseTo(parseFloat(tracks[0]), 0);
		const cell = await answers
			.locator('button')
			.first()
			.evaluate((node) => {
				const cs = getComputedStyle(node);
				return { minHeight: cs.minHeight, fontSize: cs.fontSize };
			});
		expect(cell).toEqual({ minHeight: '64px', fontSize: '13px' });

		const name = await sheet.getByRole('textbox', { name: 'Show name' }).evaluate((node) => {
			const cs = getComputedStyle(node);
			return {
				height: cs.height,
				padding: [cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft],
				fontSize: cs.fontSize,
				borderTopWidth: cs.borderTopWidth
			};
		});
		expect(name).toEqual({
			height: '52px',
			padding: ['0px', '14px', '0px', '14px'],
			fontSize: '16px',
			borderTopWidth: '1px'
		});

		await expect(sheet.locator('.sl.order-label')).toContainText('SEASONS · 2');
		await expect(sheet.locator('.sl.order-label')).toContainText('THE ORDER IS THE NUMBERING');
	});

	test('The ONE SHOW sheet: numbered rows and the merge foot', async ({ page }) => {
		const sheet = await openShow(page);
		const rows = sheet.locator('.rows.grows .row');
		await expect(rows).toHaveCount(2);
		await expect(rows.nth(0).locator('.num')).toHaveText('S1');
		await expect(rows.nth(1).locator('.num')).toHaveText('S2');

		// The design's meta line: the source's name, EP., the year,
		// WATCHED in ink and how many episodes are on disk.
		const line = rows.first().locator('.t .b');
		await expect(line).toHaveText('KICKASSANIME · 2 EP. · 2023 · 1 WATCHED · 1 HERE');
		await expect(line.locator('.ink')).toHaveText('1 WATCHED');
		await expect(rows.nth(1).locator('.t .b')).toHaveText(
			'KICKASSANIME · 2 EP. · 2026 · 1 WATCHED · 1 HERE'
		);

		const row = await rows.first().evaluate((node) => {
			const cs = getComputedStyle(node);
			const num = getComputedStyle(node.querySelector('.num') as Element);
			const cover = (node.querySelector('.cov .cover') as HTMLElement).getBoundingClientRect();
			const nudges = [...node.querySelectorAll('.nudge')].map(
				(n) => n.getBoundingClientRect().width
			);
			const title = getComputedStyle(node.querySelector('.t .a') as Element);
			const meta = getComputedStyle(node.querySelector('.t .b') as Element);
			return {
				minHeight: cs.minHeight,
				numWidth: num.width,
				coverWidth: Math.round(cover.width),
				coverHeight: Math.round(cover.height),
				nudges,
				title: [title.fontSize, title.fontWeight],
				meta: [meta.fontSize, meta.fontWeight]
			};
		});
		expect(row).toEqual({
			minHeight: '64px',
			numWidth: '52px',
			coverWidth: 34,
			coverHeight: 49,
			nudges: [44, 44],
			title: ['14px', '500'],
			meta: ['11px', '400']
		});

		const keeps = sheet.locator('.keeps');
		await expect(keeps).toContainText("S2'S EPISODES BECOME");
		await expect(keeps).toContainText('EACH SEASON KEEPS ITS SOURCE ENTRY');

		const foot = await sheet.locator('.sfoot').evaluate((node) => {
			const cs = getComputedStyle(node);
			const button = (node.querySelector('.create') as HTMLElement).getBoundingClientRect();
			return { height: cs.height, buttonWidth: Math.round(button.width) };
		});
		const width = await sheet.evaluate((node) => Math.round(node.getBoundingClientRect().width));
		expect(foot.height).toBe('64px');
		expect(foot.buttonWidth).toBe(width);
		await expect(
			sheet.getByRole('button', { name: /MERGE · 2 SEASONS INTO ONE SERIES/ })
		).toBeVisible();
		await expect(sheet.locator('.create')).toContainText('UNDO AFTER');
	});
});

/**
 * A merged show's series screen (doc/ANIME.md, "A merged show's screen"):
 * the count line, the list's season heads and folds, DOWNLOAD per season,
 * SOURCE a line a season with MOVE → on each, and SEASONS · EDIT's ↑ ↓ and
 * UNGROUP with their bands. On every device project, each at its own size.
 */
test.describe('a merged show’s series screen', () => {
	let showId = 0;
	const idOf = (title: string) => {
		const db = new Database(dbPath, { readonly: true });
		const id = (db.prepare(`SELECT id FROM series WHERE title = ?`).get(title) as { id: number })
			.id;
		db.close();
		return id;
	};
	const sourceTitles = () => {
		const db = new Database(dbPath, { readonly: true });
		const rows = db
			.prepare(
				`SELECT source_title AS t FROM series_season_facts WHERE series_id = ? ORDER BY season`
			)
			.all(showId) as { t: string }[];
		db.close();
		return rows.map((r) => r.t);
	};

	// The library's GROUP · ONE SHOW, posted as its sheet posts it, before the first case.
	test.beforeEach(async ({ page }) => {
		if (showId) return;
		const form = new URLSearchParams({ answer: 'show', name: SHOW[0] });
		for (const title of SHOW) form.append('series', String(idOf(title)));
		const r = await page.request.post('/?/group', {
			data: form.toString(),
			headers: {
				'content-type': 'application/x-www-form-urlencoded',
				accept: 'text/html',
				origin: base
			},
			maxRedirects: 0
		});
		expect(r.status()).toBe(303);
		showId = Number(/\/series\/(\d+)/.exec(r.headers()['location'] ?? '')?.[1]);
		expect(showId).toBe(idOf(SHOW[0]));
	});

	test('the count line, the season heads and folds, as the board draws them', async ({ page }) => {
		await page.goto(`/series/${showId}`);
		const count = page.locator('.names .count').first();
		await expect(count).toHaveText('12 EPISODES · 3 SEASONS · 7 WATCHED');
		await expect(count.locator('.ink')).toHaveText('12 EPISODES · 3 SEASONS');

		const list = page.locator('section.list');
		// S1, watched through, is one fold, its season in ink.
		const folds = list.locator('li.fold button');
		await expect(folds.nth(0)).toHaveText(/↑ SEASON 1 · EP\. 1 – 4\s*4 WATCHED · SHOW/);
		await expect(folds.nth(0).locator('.ink')).toHaveText('SEASON 1');
		// S2 is being watched: its head, and its own watched run folded under it.
		const heads = list.locator('li.season.show-head');
		await expect(heads).toHaveCount(2);
		await expect(heads.nth(0).locator('.l > span').first()).toHaveText('SEASON 2 · EP. 1 – 6');
		await expect(heads.nth(0).locator('.s')).toHaveText(SHOW[1]);
		await expect(heads.nth(0).locator('.d')).toHaveText('3 WATCHED · 3 HERE');
		await expect(folds.nth(1)).toHaveText(/↑ EP\. 1 – 3\s*WATCHED · SHOW/);
		// S3 streams: said once, on its head, with what is out of what the catalogue counts.
		await expect(heads.nth(1).locator('.l > span').first()).toHaveText('SEASON 3 · EP. 1 – 2');
		await expect(heads.nth(1).locator('.s')).toHaveText(`${SHOW[2]} · 2 OF 12 OUT`);
		await expect(heads.nth(1).locator('.d')).toHaveText('STREAMS · NOTHING DOWNLOADED');
		// Episodes 4 to 6 of S2 and both of S3 are rows; S1's and S2's watched run are folded.
		await expect(list.locator('li.entry')).toHaveCount(5);

		// The board's measurements: a 56px head, the title under it 12px and dim, a 52px fold.
		const head = await heads.nth(0).evaluate((node) => {
			const cs = getComputedStyle(node);
			const sub = getComputedStyle(node.querySelector('.s') as Element);
			const label = getComputedStyle(node.querySelector('.d') as Element);
			return {
				minHeight: cs.minHeight,
				tall: node.getBoundingClientRect().height >= 56,
				font: cs.fontSize,
				sub: [sub.fontSize, sub.fontWeight],
				dim: sub.color === label.color
			};
		});
		expect(head).toEqual({
			minHeight: '56px',
			tall: true,
			font: '13px',
			sub: ['12px', '400'],
			dim: true
		});
		const fold = await folds.nth(1).evaluate((node) => node.getBoundingClientRect().height);
		expect(Math.round(fold)).toBe(52);

		// SHOW opens everything, as a fold always has.
		await folds.nth(1).click();
		await expect(list.locator('li.entry')).toHaveCount(12);
	});

	test('DOWNLOAD speaks per season, and SOURCE is a line a season with MOVE → on each', async ({
		page
	}) => {
		await page.goto(`/series/${showId}`);
		const dl = page.locator('.dl-row').first();
		await expect(dl.locator('.lk-a')).toHaveText('S2 · 3 of 6 here');
		await expect(dl.locator('.lk-b')).toHaveText('S3 STREAMS · NOTHING DOWNLOADED');

		// The phone folds the panel's rows under DETAILS: open it where it is.
		const details = page.getByRole('button', { name: /^DETAILS/ });
		if (await details.isVisible()) await details.click();
		const source = page.locator('.show-sources');
		await expect(source).toBeVisible();
		const lines = source.locator('.ln');
		await expect(lines.locator('.tg')).toHaveText(['S1', 'S2', 'S3']);
		// The season being watched is inverted.
		await expect(source.locator('.tg.now')).toHaveText('S2');
		await expect(lines.nth(0).locator('.a')).toHaveText('KICKASSANIME');
		await expect(lines.nth(0).locator('.b')).toHaveText('4 EP. LISTED');
		await expect(lines.nth(2).locator('.b')).toHaveText('FOLLOWED · 2 OF 12 OUT');
		await expect(lines.nth(2).locator('.b .ink')).toHaveText('FOLLOWED');
		for (const n of [1, 2, 3])
			await expect(
				source.getByRole('link', { name: `Move season ${n} to another source` })
			).toHaveAttribute('href', `/series/${showId}/move?season=${n}`);
		const tag = await source.locator('.tg.now').evaluate((node) => {
			const cs = getComputedStyle(node);
			return { width: cs.width, font: [cs.fontSize, cs.fontWeight] };
		});
		expect(tag).toEqual({ width: '64px', font: ['11px', '500'] });

		// MOVE → moves that season alone: its page names it, and a season the show lacks is no page.
		await page.goto(`/series/${showId}/move?season=3`);
		await expect(page.locator('.bar-title .s')).toContainText('SEASON 3 · NOW FROM KICKASSANIME');
		await expect(
			page.getByRole('textbox', { name: 'Search the sources for this title' })
		).toHaveValue(SHOW[2]);
		const none = await page.request.get(`/series/${showId}/move?season=9`);
		expect(none.status()).toBe(404);
	});

	test('a season’s MOVE → keeps its season through a tap, a back and a forward, and a reload', async ({
		page
	}) => {
		await page.goto(`/series/${showId}`);
		const details = page.getByRole('button', { name: /^DETAILS/ });
		if (await details.isVisible()) await details.click();
		const source = page.locator('.show-sources');
		const from = (await source.locator('.ln').nth(1).locator('.a').innerText()).trim();
		expect(from).not.toBe('');
		const scoped = async () => {
			await expect(page).toHaveURL(new RegExp(`/series/${showId}/move\\?season=2$`));
			await expect(page.locator('.bar-title .s')).toContainText(`SEASON 2 · NOW FROM ${from}`);
			await expect(
				page.getByRole('textbox', { name: 'Search the sources for this title' })
			).toHaveValue(SHOW[1]);
		};

		// A tap on the link: the app's own navigation, a push.
		await source.getByRole('link', { name: 'Move season 2 to another source' }).click();
		await scoped();
		// Back to the show, then forward again: popstate both ways.
		await page.goBack();
		await expect(page).toHaveURL(new RegExp(`/series/${showId}$`));
		await expect(page.locator('.names .count').first()).toContainText('3 SEASONS');
		await page.goForward();
		await scoped();
		// And a whole load of the same address.
		await page.reload();
		await scoped();
	});

	test('SEASONS · EDIT: ↓ renumbers with a band and UNDO, and UNGROUP’s UNDO makes the show again', async ({
		page
	}) => {
		await page.goto(`/series/${showId}`);
		await page.getByRole('button', { name: 'SEASONS · EDIT' }).click();
		const sheet = page.getByRole('dialog', { name: 'Edit seasons' });
		await expect(sheet.getByRole('button', { name: `Move ${SHOW[0]} earlier` })).toBeDisabled();
		await expect(sheet.getByRole('button', { name: `Move ${SHOW[2]} later` })).toBeDisabled();
		await sheet.getByRole('button', { name: `Move ${SHOW[0]} later` }).click();
		await page.waitForURL(new RegExp(`/series/${showId}\\?renumbered=1-2$`));
		const band = page.locator('.band', { hasText: 'S1 IS S2 NOW · S2 IS S1' });
		await expect(band).toBeVisible();
		expect(sourceTitles()).toEqual([SHOW[1], SHOW[0], SHOW[2]]);
		await band.getByRole('button', { name: 'UNDO' }).click();
		await page.waitForURL(new RegExp(`/series/${showId}$`));
		await expect(page.locator('.band', { hasText: 'IS S2 NOW' })).toHaveCount(0);
		expect(sourceTitles()).toEqual(SHOW);

		await page.getByRole('button', { name: 'SEASONS · EDIT' }).click();
		await sheet.getByRole('button', { name: /UNGROUP · 3 SERIES/ }).click();
		await page.waitForURL(new RegExp(`/series/${showId}\\?ungrouped=`));
		const split = page.locator('.band', { hasText: 'UNGROUPED · 3 SERIES' });
		await expect(split).toBeVisible();
		expect(sourceTitles()).toEqual([]);
		await split.getByRole('button', { name: 'UNDO' }).click();
		await page.waitForURL(new RegExp(`/series/${showId}$`));
		expect(sourceTitles()).toEqual(SHOW);
		await expect(page.locator('.names .count').first()).toHaveText(
			'12 EPISODES · 3 SEASONS · 7 WATCHED'
		);
	});

	test('an anime of one season keeps the screen it had', async ({ page }) => {
		await page.goto(`/series/${idOf(SINGLE)}`);
		const count = page.locator('.names .count').first();
		await expect(count).toHaveText('3 EPISODES · 1 SEASON · 1 WATCHED');
		await expect(count.locator('.ink')).toHaveCount(0);
		await expect(page.locator('li.season.show-head')).toHaveCount(0);
		await expect(page.locator('li.season')).toHaveText([/SEASON 1 · EP\. 1 – 3\s*1 WATCHED/]);
		await expect(page.locator('.show-sources')).toHaveCount(0);
		await expect(page.getByRole('button', { name: 'SEASONS · EDIT' })).toHaveCount(0);
		await expect(page.locator('.dl-row .lk-a').first()).not.toContainText(' here');
	});
});
