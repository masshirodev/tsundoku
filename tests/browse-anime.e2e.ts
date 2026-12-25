import { test, expect } from './helpers/hydrated';
import Database from 'better-sqlite3';
import { parse } from 'devalue';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { ANIME_SOURCE } from './browse-world';
import { ownId } from './helpers/own-id';

/**
 * An anime series in the library and on the series screen (doc/ANIME.md), on
 * the browse server's seeded "Tsukiakari no Ryokōsha" (tests/browse-setup.ts).
 * The design's literals are pinned, so a tidy-up can't round them away.
 */

test('the library has an ANIME shelf, and CONTINUE says the episode and the time left', async ({
	page
}) => {
	await page.goto('/');
	await expect(page.locator('.cont')).toContainText('ANIME · S2 EP. 7 · 14:32 LEFT');
	// The episode's bar, 568 of 1,440 s, not the series' 18 of 24.
	await expect(page.locator('.cont')).toContainText('39%');
	const tab = page.getByRole('link', { name: /^ANIME/ });
	await expect(tab).toBeVisible();
	await tab.click();
	await expect(page.locator('.grid .tile', { hasText: 'Tsukiakari no Ryokōsha' })).toBeVisible();
});

test('an anime series: its count, CONTINUE, and episodes by season', async ({ page }) => {
	await page.goto('/');
	await page.getByRole('link', { name: /^ANIME/ }).click();
	await page.locator('.grid .tile', { hasText: 'Tsukiakari no Ryokōsha' }).click();
	await expect(page).toHaveURL(/\/series\/\d+/);

	await expect(page.locator('.names .meta')).toHaveText('ANIME · ANIMEPAHE · ONGOING');
	await expect(page.locator('.names .count')).toHaveText('24 EPISODES · 2 SEASONS · 18 WATCHED');
	await expect(page.locator('a.cta')).toContainText('▶ CONTINUE');
	await expect(page.locator('a.cta')).toContainText('S2 · EP. 7 · 14:32 LEFT');

	const list = page.getByRole('region', { name: 'Episodes' });
	await expect(list.locator('.title')).toContainText('01 — EPISODES');
	await expect(list.locator('.title')).toContainText('24 · 18 WATCHED');
	// Season 1 is watched through: one row, folded.
	const fold = list.locator('.fold button');
	await expect(fold).toContainText('↑ SEASON 1 · EP. 1 – 12');
	await expect(fold).toContainText('12 WATCHED · SHOW');
	await expect(list.locator('.season')).toHaveText(['SEASON 2 · EP. 1 – 12 6 WATCHED']);

	const row = (title: string) => list.locator('.entry', { hasText: title });
	await expect(row('The Lantern Market').locator('.status')).toHaveText('14:32 LEFT');
	await expect(row('The Lantern Market').locator('.num')).toHaveText('7');
	await expect(row('The Lantern Market').locator('.bar')).toBeVisible();
	await expect(row('Salt Road').locator('.status')).toHaveText('410 MB');
	await expect(row("The Ferryman's Count").locator('.status')).toHaveText('NOT DOWNLOADED');
	await expect(row('Two Roads North').locator('.status')).toHaveText('WATCHED');
	await expect(list.locator('.entry', { hasText: 'RECAP · 24 MIN' })).toHaveCount(1);
	await expect(list.locator('.entry', { hasText: 'FILLER · 24 MIN' })).toHaveCount(1);

	// The design's measurements: 72px rows, a 96×54 picture, a 64px number column.
	const btn = row('Salt Road').locator('.entry-btn');
	await expect(btn).toHaveCSS('height', '72px');
	await expect(row('Salt Road').locator('.thumb')).toHaveCSS('width', '96px');
	await expect(row('Salt Road').locator('.thumb')).toHaveCSS('height', '54px');
	await expect(row('Salt Road').locator('.num')).toHaveCSS('width', '64px');
	await expect(row('Salt Road').locator('.t')).toHaveCSS('font-size', '16px');
	await expect(row('Salt Road').locator('.m')).toHaveCSS('font-size', '12px');
	await expect(list.locator('.season')).toHaveCSS('height', '44px');
	await expect(fold).toHaveCSS('height', '52px');

	// SHOW opens season 1; # finds an episode by its number in the season being watched.
	await fold.click();
	await expect(list.locator('.season')).toHaveCount(2);
	await list.getByRole('button', { name: 'Go to episode number' }).click();
	await page.getByLabel('GO TO EP.').fill('9');
	await page.getByLabel('GO TO EP.').press('Enter');
	await expect(row('A Letter from Hollin')).toHaveClass(/flash/);
});

test('a failed episode’s row says what its host did, in whole where the list is wide, and fits a phone', async ({
	page
}) => {
	const file = readdirSync(process.env.TMPDIR!).find((f) =>
		/^tsundoku-e2e-browse-.*\.sqlite$/.test(f)
	);
	const db = new Database(join(process.env.TMPDIR!, file!));
	let series = 0;
	try {
		// A show of its own, gone after: no other case's queue or shelf has it for long.
		const root = (db.prepare(`SELECT id FROM roots WHERE name = 'Library'`).get() as { id: number })
			.id;
		const now = Date.now();
		series = Number(
			db
				.prepare(
					`INSERT INTO series (root_id, title, kind, source, status, added_at, indexed_at, origin_key)
					VALUES (?, 'A Show Refused', 'anime', 'AnimePahe', 'ongoing', ?, ?, ?)`
				)
				.run(root, now, now, `aniyomi:${ANIME_SOURCE.id}:/show/refused-${now}`).lastInsertRowid
		);
		const failed = (n: number, title: string, error: string) => {
			const id = ownId();
			db.prepare(
				`INSERT INTO entries (id, series_id, position, label, title, added_at, season, episode_number, available, source_url)
				VALUES (?, ?, ?, ?, ?, ?, 1, ?, 0, ?)`
			).run(id, series, n, `Ep. ${n}`, title, now, n, `/ep/refused-${now}-${n}`);
			db.prepare(
				`INSERT INTO download_queue (entry_id, series_id, position, state, tries, failure, error, queued_at)
				VALUES (?, ?, ?, 'failed', 3, 'source', ?, ?)`
			).run(id, series, n, error, now);
		};
		failed(1, 'The Long Quota', 'TIDEWATER · THE HOST IS OVER ITS LIMIT · TRY LATER');
		failed(2, 'The Plain Fault', 'Server returned 5XX Server Error reply');

		await page.setViewportSize({ width: 1440, height: 900 });
		await page.goto(`/series/${series}`);
		const row = (title: string) => page.locator('.entry', { hasText: title });
		const status = row('The Long Quota').locator('.status');
		await expect(status.locator('.said')).toHaveText('FAILED · 3 TRIES');
		await expect(status.locator('.why:visible')).toHaveText(
			'THE HOST IS OVER ITS LIMIT · TRY LATER'
		);
		// A failure no host explained says what it always did.
		await expect(row('The Plain Fault').locator('.said')).toHaveText('FAILED · 3 TRIES');
		await expect(row('The Plain Fault').locator('.why')).toHaveCount(0);

		await page.setViewportSize({ width: 360, height: 740 });
		await expect(status.locator('.why:visible')).toHaveText('HOST OVER LIMIT');
		const fits = await row('The Long Quota').evaluate((el) => {
			const box = (s: string) => el.querySelector(s)!.getBoundingClientRect();
			const [r, s, t] = [el.getBoundingClientRect(), box('.status'), box('.text')];
			return {
				height: el.querySelector('.entry-btn')!.getBoundingClientRect().height,
				inside: s.right <= r.right && s.top >= r.top && s.bottom <= r.bottom,
				apart: t.right <= s.left + 0.5,
				title: t.width > 80,
				page: document.documentElement.scrollWidth <= innerWidth
			};
		});
		expect(fits).toEqual({ height: 72, inside: true, apart: true, title: true, page: true });
	} finally {
		db.prepare(`DELETE FROM series WHERE id = ?`).run(series);
		db.close();
	}
});

test('an anime source is browsed, previewed with its EPISODES, and added by season', async ({
	page
}) => {
	await page.goto('/browse');
	await expect(page.locator('.screen > .label', { hasText: 'ANIME' })).toBeVisible();
	await page
		.getByRole('link', { name: new RegExp(ANIME_SOURCE.name) })
		.first()
		.click();
	await expect(page).toHaveURL(new RegExp(`/browse/${ANIME_SOURCE.id}$`));
	await page.locator('.grid .tile', { hasText: 'Kōri no Shiro no Majo' }).click();
	await expect(page).toHaveURL(/\/downloads\/source\//);
	const add = page.getByRole('button', { name: /ADD TO LIBRARY/ });
	// Watching first, adding beside it: ▶ starts the first episode.
	await expect(page.locator('.cta-go .cta')).toContainText('▶ EP. 1');
	await expect(page.getByRole('region', { name: 'Episodes' }).locator('.head')).toContainText(
		'4 · EVERY ONE STREAMS'
	);
	await expect(page.getByRole('region', { name: 'Episodes' })).toContainText('S2 · Ep. 2 · Thaw');
	await add.click();
	await expect(page).toHaveURL(/\/series\/\d+\?added=/);
	await expect(page.locator('.names .meta')).toHaveText('ANIME · MOONLIGHT STREAMS · COMPLETED');
	const list = page.getByRole('region', { name: 'Episodes' });
	await expect(list.locator('.season')).toHaveText([
		'SEASON 1 · EP. 1 – 2 NONE WATCHED',
		'SEASON 2 · EP. 1 – 2 NONE WATCHED'
	]);
	await expect(list.locator('.entry', { hasText: 'The First Snow' }).locator('.status')).toHaveText(
		'NOT DOWNLOADED'
	);
	await expect(page.locator('a.cta')).toContainText('▶ START');
	await expect(page.locator('a.cta')).toContainText('S1 · EP. 1 · STREAMS');
});

test('the KIND band narrows BROWSE to one kind of source, and ALL brings every one back', async ({
	page
}) => {
	await page.goto('/browse');
	const band = page.getByRole('navigation', { name: 'Kinds' });
	await expect(band.locator('.kc.on')).toContainText('ALL');
	const anime = band.locator('.kc', { hasText: 'ANIME' });
	await expect(anime).toBeVisible();
	await expect(band.locator('.kc', { hasText: 'MANGA' })).toBeVisible();
	const section = (word: string) => page.locator('.screen > .label', { hasText: `— ${word}` });
	await expect(section('MANGA')).toBeVisible();

	await anime.click();
	await expect(page).toHaveURL(/\/browse\?kind=anime$/);
	await expect(anime).toHaveClass(/\bon\b/);
	await expect(anime).toHaveAttribute('aria-current', 'true');
	await expect(section('ANIME')).toBeVisible();
	await expect(section('MANGA')).toHaveCount(0);
	await expect(
		page.getByRole('link', { name: new RegExp(ANIME_SOURCE.name) }).first()
	).toBeVisible();

	await band.locator('.kc', { hasText: 'ALL' }).click();
	await expect(page).toHaveURL(/\/browse$/);
	await expect(section('MANGA')).toBeVisible();
	await expect(section('ANIME')).toBeVisible();

	// A word that is no kind any source serves is ALL, never a band with nothing under it.
	await page.goto('/browse?kind=nonsense');
	await expect(band.locator('.kc.on')).toContainText('ALL');
	await expect(section('MANGA')).toBeVisible();
});

test('the KIND band is drawn the same on a load and on coming back from EXTENSIONS', async ({
	page
}) => {
	const band = page.getByRole('navigation', { name: 'Kinds' });
	// What a styled band is: one 40 px row of cells, the chosen one inverted.
	const drawn = async () => {
		await expect(band).toHaveCSS('display', 'flex');
		await expect(band).toHaveCSS('height', '40px');
		await expect(band.locator('.kc.on')).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
	};

	await page.goto('/browse');
	await drawn();
	await page.locator('a.cell.ext').click();
	await page.waitForURL(/\/browse\/extensions/);
	await page.goBack();
	await page.waitForURL(/\/browse$/);
	await drawn();
});

/** A show of the anime source by its preview's address: the fake's shows no list or search finds. */
const previewOf = (url: string) =>
	`/downloads/source/${ANIME_SOURCE.id}~${Buffer.from(url).toString('base64url')}`;

test('a pack of seasons listed as one show: episodes that share a number stay rows of their own, previewed and added', async ({
	page
}) => {
	// Moonlit Pack (Season 1-3) lists S2 Ep 20, S3 Ep 20, S1 Ep 16 and S3 Ep 16,
	// out of order, numbered within their season (tests/browse-setup.ts). A
	// repeat previews a copy of its own: the added one stays, since UNDO would
	// free its episodes' ids for the next entries, and the player keeps an
	// episode's servers by id for ten minutes.
	const { repeatEachIndex, retry } = test.info();
	const copy = repeatEachIndex * 10 + retry;
	await page.goto(previewOf(copy ? `/show/pack/${copy}` : '/show/pack'));
	const eps = page.getByRole('region', { name: 'Episodes' });
	await expect(eps.locator('.head')).toContainText('4 · EVERY ONE STREAMS');
	for (const name of ['S2 · Ep. 20', 'S3 · Ep. 20', 'S1 · Ep. 16', 'S3 · Ep. 16'])
		await expect(eps.getByRole('button', { name: `Play ${name}`, exact: true })).toHaveCount(1);
	await page.getByRole('button', { name: /ADD TO LIBRARY/ }).click();
	await expect(page).toHaveURL(/\/series\/\d+\?added=/);
	await expect(page.locator('.names .count')).toHaveText('4 EPISODES · 3 SEASONS');
	const list = page.getByRole('region', { name: 'Episodes' });
	await expect(list.locator('.season')).toHaveText([
		'SEASON 1 · EP. 16 NONE WATCHED',
		'SEASON 2 · EP. 20 NONE WATCHED',
		'SEASON 3 · EP. 16 – 20 NONE WATCHED'
	]);
	await expect(list.locator('.entry')).toHaveCount(4);
});

test('an episode a site has only as a season’s zip: the extension’s words reach the player', async ({
	page
}) => {
	// Moonlit Zip's extension throws "Only Zip Pack Available" for an episode's
	// videos, as the engine answers a throw: 500 with its words. The preview
	// can't know before it asks, so the refusal is the player's to say
	// (doc/BROWSE.md, "A pack of seasons, and an episode only in a season's zip").
	await page.goto(previewOf('/show/zip'));
	const asked = page.waitForResponse((r) =>
		/^\/api\/anime\/episode\/\d+\/videos$/.test(new URL(r.url()).pathname)
	);
	await page.getByRole('button', { name: 'Play S1 · Ep. 1', exact: true }).click();
	await expect(page).toHaveURL(/\/read\/\d+/);
	const answer = await asked;
	expect(answer.status()).toBe(503);
	expect(await answer.json()).toEqual({ failed: 'source', message: 'Only Zip Pack Available' });
	const panel = page.locator('.inter');
	await expect(panel.locator('.label')).toHaveText('ONLY AS A SEASON ZIP');
	await expect(panel).toContainText('("Only Zip Pack Available")');
	await expect(panel).toContainText('NO SERVER TO TRY');
});

test.describe('the zip words after TRY AGAIN', () => {
	// The answer is held by page.route, which a service worker's fetch would pass by.
	test.use({ serviceWorkers: 'block' });

	test('TRY AGAIN that meets another refusal says that one, not the zip’s words again', async ({
		page
	}) => {
		// The second answer is the one the videos route writes for a source that
		// took too long (EngineError 'source' from engine/client.ts' `unreachable`):
		// no zip in its words, so nothing the first answer said may stay.
		let asked = 0;
		await page.route(/\/api\/anime\/episode\/\d+\/videos/, async (route) => {
			asked++;
			if (asked === 1) return route.continue();
			await route.fulfill({
				status: 503,
				contentType: 'application/json',
				body: JSON.stringify({
					failed: 'source',
					message: 'The source took longer than 60 s to answer'
				})
			});
		});
		await page.goto(previewOf('/show/zip'));
		await page.getByRole('button', { name: 'Play S1 · Ep. 1', exact: true }).click();
		await expect(page).toHaveURL(/\/read\/\d+/);
		const panel = page.locator('.inter');
		await expect(panel.locator('.label')).toHaveText('ONLY AS A SEASON ZIP');
		const again = page.waitForRequest((r) => /[?&]fresh=1/.test(r.url()));
		await panel.getByRole('button', { name: 'TRY AGAIN', exact: true }).click();
		await again;
		await expect(panel.locator('.label')).toHaveText('NO SERVER ANSWERED');
		await expect(panel).not.toContainText('Only Zip Pack Available');
		await expect(panel).not.toContainText('NO SERVER TO TRY');
		expect(asked).toBeGreaterThanOrEqual(2);
	});
});

test('▶ and ADD on a show whose source lists only a season’s zip: the band says the source’s claim, with its words', async ({
	page,
	baseURL
}) => {
	// Moonlit Zip List's extension throws "Only Zip Pack Available" while it
	// lists episodes (tests/browse-setup.ts). ▶ and ADD ask for the list again
	// once the one the preview showed is ten minutes old (`SHOWN_MS`); a preview
	// never shown is asked at once, so a press posted straight to the action is
	// that late press.
	const preview = previewOf('/show/ziplist');
	const words =
		'THE SOURCE SAYS IT HAS ONLY A SEASON ZIP · NOTHING CHANGED · TRY AGAIN LATER, OR ANOTHER SOURCE';
	const origin = new URL(baseURL!).origin;
	for (const [action, form] of [
		['open', { ep: '/ep/ziplist-s1e1' }],
		['add', { from: '' }],
		['addDownload', { which: 'next', from: '' }]
	] as const) {
		const r = await page.request.post(`${preview}?/${action}`, {
			form,
			headers: { origin, 'x-sveltekit-action': 'true', accept: 'application/json' }
		});
		const answer = (await r.json()) as { type: string; status: number; data: string };
		expect(answer, action).toMatchObject({ type: 'failure', status: 409 });
		expect(parse(answer.data), action).toEqual({
			message: words,
			detail: 'Only Zip Pack Available'
		});
	}
	// The page's own ▶, as a form posted without script: the band draws the
	// app's words over the source's, not NOTHING CHANGED.
	await page.goto(preview);
	const posted = page.waitForResponse(
		(r) => r.request().method() === 'POST' && new URL(r.url()).search === '?/open'
	);
	await page.evaluate(() => {
		const f = document.createElement('form');
		f.method = 'POST';
		f.action = '?/open';
		const ep = document.createElement('input');
		ep.name = 'ep';
		ep.value = '/ep/ziplist-s1e1';
		f.append(ep);
		document.body.append(f);
		f.submit();
	});
	// Its status is the page's own; the 409 is pinned on the answers above.
	await posted;
	const band = page.locator('.band', { hasText: 'ONLY A SEASON ZIP' });
	await expect(band.locator('.title')).toHaveText(words);
	await expect(band.locator('.detail')).toHaveText('THE SOURCE SAID: Only Zip Pack Available');
});

test('an episode plays from the preview without ADD, and the series stays off the shelves', async ({
	page
}) => {
	test.setTimeout(60_000);
	await page.goto(`/browse/${ANIME_SOURCE.id}`);
	await page.locator('.grid .tile', { hasText: 'Yuki no Tabibito' }).click();
	await expect(page).toHaveURL(/\/downloads\/source\//);
	const preview = page.url();
	await page.getByRole('button', { name: 'Play S1 · Ep. 1 · The First Snow' }).click();
	await expect(page).toHaveURL(/\/read\/\d+/);
	await expect(page.locator('.player')).toBeVisible();
	// The player's top bar offers + ADD where a library series has nothing.
	await expect(
		page.getByRole('region', { name: 'Controls' }).getByRole('button', { name: '+ ADD' })
	).toBeVisible();
	// Watched a little, as the player reports it, so HISTORY has a row.
	const entryId = Number(/\/read\/(\d+)/.exec(page.url())![1]);
	const back = await page.locator('a[href*="/series/"]').first().getAttribute('href');
	const seriesId = Number(/\/series\/(\d+)/.exec(back!)![1]);
	const watched = await page.request.post('/api/reading', {
		data: { seriesId, entryId, kind: 'page', page: 2, length: 8 }
	});
	expect(await watched.json()).toEqual({ saved: true });
	// ← SERIES is its preview, with + ADD still offered: it was never added.
	await page.goto(preview);
	await expect(page.getByRole('button', { name: /ADD TO LIBRARY/ })).toBeVisible();
	// The record says what it is, and ▶ continues where it stopped.
	const record = page.locator('.row.record');
	await expect(record).toContainText('Not in library · 0 of 4 watched');
	await expect(record).toContainText('KEPT UNTIL');
	await expect(page.locator('.names .meta')).toContainText('NOT IN LIBRARY');
	await expect(page.locator('.cta-go .cta')).toContainText('▶ EP. 1');
	await expect(page.locator('.ch.progress')).toHaveCount(1);
	await page.goto('/?shelf=all');
	await expect(page.locator('.grid .tile', { hasText: 'Yuki no Tabibito' })).toHaveCount(0);
	await page.goto('/history');
	await expect(page.locator('.history')).toContainText('NOT IN LIBRARY');
	await expect(page.locator('.row.record').getByRole('button', { name: '+ ADD' })).toBeVisible();
	// FORGET: the place goes; HISTORY keeps the reading, dimmed, with FIND →.
	await page.goto(preview);
	await record.getByRole('button', { name: 'FORGET' }).click();
	await expect(page.locator('.row.record')).toHaveCount(0);
	await page.goto('/history');
	await expect(page.locator('.row.pruned')).toContainText('NOT KEPT · FORGOTTEN');
	await expect(page.locator('.row.pruned').getByRole('link', { name: 'FIND →' })).toBeVisible();
});

test.describe('the player, tablet landscape', () => {
	test.use({ viewport: { width: 1280, height: 800 } });

	test('a server that fails is passed over, subtitles, SKIP INTRO, the sheet, the NEXT page', async ({
		page
	}) => {
		test.setTimeout(90_000);
		await page.goto('/');
		await page.getByRole('link', { name: /^ANIME/ }).click();
		await page.locator('.grid .tile', { hasText: 'Tsukiakari no Ryokōsha' }).click();
		await page
			.getByRole('region', { name: 'Episodes' })
			.locator('.entry', { hasText: 'A Letter from Hollin' })
			.locator('.entry-btn')
			.click();
		await expect(page).toHaveURL(/\/read\/\d+/);
		const player = page.locator('.player');
		const shown = async () => {
			// A move, not a jitter: the controls come back after a real one.
			await page.mouse.move(120, 120);
			await page.mouse.move(640, 300 + Math.random() * 10);
		};
		// A browser that won't start a video by itself is started by a tap, as a person would.
		// It may also start by itself between a look at ▶ and the tap (server 2 taking
		// over), and then the bar hides from under the tap, which waited on it until the
		// clip had played through every episode (red on its base too): so ▶ is
		// tapped only while the picture is still paused, and again until it plays.
		const pp = player.locator('.cluster .pp');
		await expect(pp).toBeVisible({ timeout: 20_000 });
		const playing = () =>
			page.evaluate(() => {
				const v = document.querySelector('.stage video') as HTMLVideoElement | null;
				return !!v && !v.paused;
			});
		await expect(async () => {
			if (await playing()) return;
			await shown();
			if ((await pp.getAttribute('aria-label')) === 'Play') await pp.click({ timeout: 1000 });
			expect(await playing()).toBe(true);
		}).toPass({ timeout: 20_000 });

		// Server 1 sent nothing: server 2 plays, at the same second, by itself.
		await expect(player.locator('.subs .line')).toHaveText('There is a town past this ridge.', {
			timeout: 20_000
		});
		await expect(player.getByRole('button', { name: 'SKIP INTRO →' })).toBeVisible();
		await shown();
		await expect(player.locator('.top .t')).toContainText(
			'Tsukiakari no Ryokōsha · A Letter from Hollin'
		);
		await expect(player.locator('.cells .grow')).toHaveText('EN SUBS · 360P · 1×');
		// The design's frame: a 64px top bar, a 56px scrubber over 64px cells, a 96px cluster.
		await expect(player.locator('.top')).toHaveCSS('height', '64px');
		await expect(player.locator('.scrubrow')).toHaveCSS('height', '56px');
		await expect(player.locator('.cells')).toHaveCSS('height', '64px');
		await expect(player.locator('.cluster button').first()).toHaveCSS('width', '96px');

		// The sheet names the servers, the one that stopped and the one playing.
		await player.locator('.cells .grow').click();
		const sheet = page.getByRole('dialog', { name: 'Playback settings' });
		await expect(sheet).toContainText('PLAYBACK · EP. 9');
		await expect(sheet.locator('.li.on')).toContainText('KWIK');
		await expect(sheet.locator('.li.on')).toContainText('● PLAYING · UP TO 360P');
		await expect(sheet.locator('.li.off')).toContainText('BROKEN');
		await expect(sheet.locator('.li.off')).toContainText('STOPPED');
		await expect(sheet).toHaveCSS('width', '520px');
		await sheet.getByRole('button', { name: 'Close' }).click();

		// The ending offers the next: STAY on its card keeps this episode's end,
		// where the NEXT page waits with PLAY NOW and no countdown.
		const card = player.locator('.endcard');
		await expect(card).toContainText('Episode 10', { timeout: 20_000 });
		await card.getByRole('button', { name: 'STAY' }).click();
		const inter = player.locator('.inter');
		await expect(inter).toContainText('Episode 10', { timeout: 20_000 });
		await expect(inter.getByRole('button', { name: 'PLAY NOW →' })).toBeVisible();
		await expect(inter).not.toContainText('PLAYS IN');
		await expect(inter.getByRole('button', { name: 'STAY' })).toHaveCount(0);
		const at = page.url();
		await page.waitForTimeout(3000);
		expect(page.url()).toBe(at);
		// A link cell keeps its padding as the button cells do (the reset outranked it).
		await expect(inter.getByRole('link', { name: '← SERIES' })).toHaveCSS('padding-right', '24px');

		// Watching is reading: the episode is WATCHED on its series.
		await inter.getByRole('link', { name: '← SERIES' }).click();
		await expect(
			page
				.getByRole('region', { name: 'Episodes' })
				.locator('.entry', { hasText: 'A Letter from Hollin' })
				.locator('.status')
		).toHaveText('WATCHED');
	});

	test('an episode is watched the moment playback reaches its ending’s start', async ({ page }) => {
		test.setTimeout(90_000);
		// A show of its own, gone after. The player sends no `finish` for an
		// episode already watched, so on a seeded episode a second copy of the
		// case (a `--repeat-each` on this one server) met the first's WATCHED and
		// waited out the test; and the tv project plays the seed's EP. 11 beside it.
		const file = readdirSync(process.env.TMPDIR!).find((f) =>
			/^tsundoku-e2e-browse-.*\.sqlite$/.test(f)
		);
		const db = new Database(join(process.env.TMPDIR!, file!));
		// The delete then takes the episode and its reading rows with it, so no
		// HISTORY or CONTINUE row is left naming a series that is gone.
		db.pragma('foreign_keys = ON');
		let series = 0;
		try {
			const root = (
				db.prepare(`SELECT id FROM roots WHERE name = 'Library'`).get() as { id: number }
			).id;
			const now = Date.now();
			const id = ownId();
			const show = `/show/lantern-${id}`;
			series = Number(
				db
					.prepare(
						`INSERT INTO series (root_id, title, kind, source, status, added_at, indexed_at, origin_key)
						VALUES (?, 'The Lantern Keeper', 'anime', 'AnimePahe', 'ongoing', ?, ?, ?)`
					)
					.run(root, now, now, `aniyomi:${ANIME_SOURCE.id}:${show}`).lastInsertRowid
			);
			// Any address but a zip's gets the fake engine's servers: Broken, then
			// Kwik's 8 s clip with its Ending at 6-8 s (tests/browse-setup.ts).
			db.prepare(
				`INSERT INTO entries (id, series_id, position, label, title, added_at, season, episode_number, available, source_url)
				VALUES (?, ?, 1, 'Ep. 1', 'A Wick Trimmed Short', ?, 1, 1, 0, ?)`
			).run(id, series, now, `/ep/lantern-${id}`);

			await page.goto(`/series/${series}`);
			const row = page
				.getByRole('region', { name: 'Episodes' })
				.locator('.entry', { hasText: 'A Wick Trimmed Short' });
			// Waited on from before the first press, so a `finish` sent early is
			// still seen, and only this episode's: another case's can't stand in.
			const finished = page.waitForResponse(
				(r) =>
					r.url().endsWith('/api/reading') &&
					r.request().postDataJSON()?.kind === 'finish' &&
					r.request().postDataJSON()?.entryId === id
			);
			await row.locator('.entry-btn').click();
			const player = page.locator('.player');
			const pp = player.locator('.cluster .pp');
			await expect(pp).toBeVisible({ timeout: 20_000 });
			// Server 1's failover notice can hold the middle as the tap lands, and the
			// click then waits out the test (1 run in 4 under load): the player's own
			// key starts it without a tap, as the SKIP ENDING case does. Again until
			// it plays: a Play read before the player's own `play()` and pressed
			// after it pauses the starting clip at 0:00.
			await expect(async () => {
				if ((await pp.getAttribute('aria-label')) === 'Play') await page.keyboard.press('Space');
				expect(
					await page.evaluate(() => (document.querySelector('video')?.currentTime ?? 0) > 0)
				).toBe(true);
			}).toPass({ timeout: 20_000 });
			// The clip's ending starts at 6 s: reaching it is enough, no skip. The
			// player says so to the server, and the series is read once it has: a
			// fixed 1.5 s for that was too short under a loaded suite. Paused first,
			// so the mark is the ending's start reached, not the clip's end at 8 s.
			// The seek still reports the place, and so the finish.
			await page.evaluate(() => {
				const v = document.querySelector('video');
				if (v) {
					v.pause();
					v.currentTime = 6.3;
				}
			});
			await finished;
			// Paused, it never reaches the END page and its ← SERIES: back is the series.
			await page.goBack();
			await expect(page).toHaveURL(new RegExp(`/series/${series}$`));
			await expect(row.locator('.status')).toHaveText('WATCHED');
			// The ending the mark came from is the source's, and the show is still its
			// one episode: nothing asked the engine for its list and folded it elsewhere.
			expect(db.prepare(`SELECT ending_at FROM entries WHERE id = ?`).get(id)).toEqual({
				ending_at: 6
			});
			expect(db.prepare(`SELECT id FROM entries WHERE series_id = ?`).all(series)).toEqual([
				{ id }
			]);
		} finally {
			db.prepare(`DELETE FROM series WHERE id = ?`).run(series);
			db.close();
		}
	});

	test('an episode that ends flows into the next, with no countdown', async ({ page }) => {
		test.setTimeout(90_000);
		await page.goto('/');
		await page.getByRole('link', { name: /^ANIME/ }).click();
		await page.locator('.grid .tile', { hasText: 'Tsukiakari no Ryokōsha' }).click();
		const list = page.getByRole('region', { name: 'Episodes' });
		// Not the last episode's case: SKIP ENDING (below) plays that one, and an
		// episode this flows into is left with a place of its own.
		await list.locator('.entry', { hasText: 'A Letter from Hollin' }).locator('.entry-btn').click();
		await expect(page).toHaveURL(/\/read\/\d+/);
		const from = page.url();
		const player = page.locator('.player');
		const pp = player.locator('.cluster .pp');
		await expect(pp).toBeVisible({ timeout: 20_000 });
		await expect(async () => {
			if ((await pp.getAttribute('aria-label')) === 'Play') await page.keyboard.press('Space');
			expect(
				await page.evaluate(() => (document.querySelector('video')?.currentTime ?? 0) > 0)
			).toBe(true);
		}).toPass({ timeout: 20_000 });
		// The controls hide by themselves as it plays untouched.
		await expect(player).not.toHaveClass(/\bchrome\b/, { timeout: 10_000 });
		await page.evaluate(() => {
			const v = document.querySelector('video');
			if (v && v.duration) v.currentTime = v.duration - 0.3;
		});
		// The next episode opens as this one ends: no PLAYS IN page in between.
		await expect(page).not.toHaveURL(from, { timeout: 15_000 });
		await expect(page).toHaveURL(/\/read\/\d+/);
		await expect(page.getByText(/PLAYS IN/)).toHaveCount(0);
		// It starts as the last one left off: the controls stay hidden while it
		// loads, not brought up over a picture nobody touched.
		// Read at the moment, never retried: a retried "not shown" passes anyway
		// once the controls' own 4 s hide has run.
		for (let i = 0; i < 6; i++) {
			expect(await player.evaluate((el) => el.classList.contains('chrome'))).toBe(false);
			await page.waitForTimeout(250);
		}
		// Left at once: every episode here is an 8 s clip, so one left playing flows
		// on through the rest, and SKIP ENDING (below) needs the last unwatched.
		await page.goto('/');
	});

	test('SKIP ENDING marks the episode watched as it is pressed', async ({ page }) => {
		test.setTimeout(90_000);
		await page.goto('/');
		await page.getByRole('link', { name: /^ANIME/ }).click();
		await page.locator('.grid .tile', { hasText: 'Tsukiakari no Ryokōsha' }).click();
		const list = page.getByRole('region', { name: 'Episodes' });
		// The last episode has no next, which is where SKIP ENDING is offered.
		await list.locator('.entry').last().locator('.entry-btn').click();
		const player = page.locator('.player');
		const pp = player.locator('.cluster .pp');
		await expect(pp).toBeVisible({ timeout: 20_000 });
		// The tap zone can hold the middle before the controls are shown; the
		// player's own key starts it without a tap. Again until it plays: one
		// press could land before the player took keys, and the clip then sat
		// at 0:00 for the whole case.
		await expect(async () => {
			if ((await pp.getAttribute('aria-label')) === 'Play') await page.keyboard.press('Space');
			expect(
				await page.evaluate(() => (document.querySelector('video')?.currentTime ?? 0) > 0)
			).toBe(true);
		}).toPass({ timeout: 20_000 });
		// 6.2 s is inside the ending, so the seek itself may already report the
		// episode finished before SKIP is pressed: whichever sends it,
		// the series is read once the server has it, not after a fixed second.
		const finished = page.waitForResponse(
			(r) => r.url().endsWith('/api/reading') && r.request().postDataJSON()?.kind === 'finish'
		);
		await page.evaluate(() => {
			const v = document.querySelector('video');
			if (v) v.currentTime = 6.2;
		});
		const skip = player.getByRole('button', { name: 'SKIP ENDING →' });
		await expect(skip).toBeVisible({ timeout: 10_000 });
		await skip.click();
		await finished;
		const href = await player.getByRole('link', { name: '← SERIES' }).first().getAttribute('href');
		await page.goto(href!);
		await expect(list.locator('.entry').last().locator('.status')).toHaveText('WATCHED');
	});

	test('a click plays or pauses, a double-click seeks, and the controls come back on a move', async ({
		page
	}) => {
		test.setTimeout(90_000);
		// The fixture clip is 8 s, and this test waits out the controls' fade
		// (up to 6 s) while it plays: on a loaded box the clip could end under
		// it and the end screen took the cluster away. Every play starts
		// it 10x slower, as tv-player's do.
		await page.addInitScript(() => {
			const play = HTMLMediaElement.prototype.play;
			HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
				this.playbackRate = 0.1;
				return play.call(this);
			};
		});
		await page.goto('/');
		await page.getByRole('link', { name: /^ANIME/ }).click();
		await page.locator('.grid .tile', { hasText: 'Tsukiakari no Ryokōsha' }).click();
		await page
			.getByRole('region', { name: 'Episodes' })
			.locator('.entry', { hasText: 'A Letter from Hollin' })
			.locator('.entry-btn')
			.click();
		await expect(page).toHaveURL(/\/read\/\d+/);
		const player = page.locator('.player');
		const pp = player.locator('.cluster .pp');
		// Server 1 always fails first: its notice holds the middle for 4 s, and a
		// click sent while it lands goes to the notice, after which the controls
		// fade with nothing to bring them back. Wait it out, then move as a person would.
		const notice = player.locator('.panel.servers');
		await expect(notice).toBeVisible({ timeout: 20_000 });
		await expect(notice).toBeHidden({ timeout: 10_000 });
		await page.mouse.move(120, 120);
		await page.mouse.move(640, 300);
		await expect(pp).toBeVisible();
		if ((await pp.getAttribute('aria-label')) === 'Play') await pp.click();
		await expect(pp).toHaveAttribute('aria-label', 'Pause');

		// A quarter of the way down the picture: the middle third across, but clear
		// of the centre cluster and of a server's notice, which sit at 50%.
		const box = (await player.locator('.tapzone').boundingBox())!;
		const mid = { x: box.x + box.width / 2, y: box.y + box.height * 0.25 };

		// The controls go after the mouse stops, and a resting mouse's jitter
		// doesn't bring them back; a move does. First, while the episode
		// still has its eight seconds left.
		await page.mouse.move(mid.x, mid.y);
		await expect(player).toHaveClass(/chrome/);
		await expect(player).not.toHaveClass(/chrome/, { timeout: 6000 });
		await page.mouse.move(mid.x + 2, mid.y + 1);
		await expect(player).not.toHaveClass(/chrome/);
		await page.mouse.move(mid.x + 60, mid.y + 40);
		await expect(player).toHaveClass(/chrome/);

		// The picture is a play/pause button on a desktop: a click in the middle
		// pauses at once (the side thirds wait out the double that seeks).
		await page.mouse.click(mid.x, mid.y);
		await expect(pp).toHaveAttribute('aria-label', 'Play');
		await page.mouse.click(mid.x, mid.y);
		await expect(pp).toHaveAttribute('aria-label', 'Pause');

		// The cluster is solid, never drawn half-faded over the picture: the bars
		// fade, it does not. Read before any seek: +10 s on the 8 s clip reaches
		// its end, and the end screen replaces the cluster.
		await expect(player.locator('.cluster')).toHaveCSS('transition-duration', '0s');
		await expect(player.locator('.top')).not.toHaveCSS('transition-duration', '0s');

		// Two clicks on the left third seek back 10 s, and don't pause it.
		const left = { x: box.x + box.width * 0.15, y: mid.y };
		await page.mouse.dblclick(left.x, left.y);
		await expect(player.locator('.flash .by')).toHaveText('−10 S');
		await expect(pp).toHaveAttribute('aria-label', 'Pause');

		// Two on the right third seek 10 s ahead. The clip is 8.008 s and a seek
		// stops at the end, so from anywhere in it +10 s is its end: the flash is
		// drawn while playing and the end screen replaces it within a frame or so,
		// too briefly for a poll to be sure of. Record every flash the player
		// draws from here on, then seek, then read what it drew and where it ended.
		// The −10 S one goes first, on its own 900 ms timer.
		await expect(player.locator('.flash')).toHaveCount(0);
		// The end screen too: one episode flows into the next with no countdown
		// (VideoPlayer's `onEnded`), so END · EP. 9 is drawn only while EP. 10
		// loads, and a poll for it missed it about one run in four.
		await page.evaluate(() => {
			const seen: string[] = [];
			const ends: string[] = [];
			Object.assign(window, { flashes: seen, ends });
			new MutationObserver(() => {
				for (const by of document.querySelectorAll('.player .flash .by'))
					if (!seen.includes(by.textContent ?? '')) seen.push(by.textContent ?? '');
				const end = document.querySelector('.player .inter .kick > div')?.textContent ?? '';
				if (end.startsWith('END ·') && !ends.includes(end)) ends.push(end);
			}).observe(document.body, { childList: true, subtree: true, characterData: true });
		});
		const right = { x: box.x + box.width * 0.85, y: mid.y };
		await page.mouse.dblclick(right.x, right.y);
		await expect
			.poll(() => page.evaluate(() => (window as unknown as { ends: string[] }).ends))
			.toEqual(['END · EP. 9']);
		expect(await page.evaluate(() => (window as unknown as { flashes: string[] }).flashes)).toEqual(
			['+10 S']
		);
	});
});

test('the player in portrait: the picture on top, the controls beneath, what’s next below', async ({
	page
}) => {
	await page.goto('/');
	await page.getByRole('link', { name: /^ANIME/ }).click();
	await page.locator('.grid .tile', { hasText: 'Tsukiakari no Ryokōsha' }).click();
	await page
		.getByRole('region', { name: 'Episodes' })
		.locator('.entry', { hasText: "The Ferryman's Count" })
		.locator('.entry-btn')
		.click();
	const controls = page.getByRole('region', { name: 'Controls' });
	await expect(controls).toBeVisible({ timeout: 20_000 });
	await expect(controls).toContainText('S2 · EP. 11 OF 12');
	await expect(controls).toContainText('02 — UP NEXT');
	await expect(controls.getByRole('link', { name: /Episode 12/ })).toBeVisible();
	await expect(page.locator('.player .cluster')).toBeHidden();
});

test('episodes download into their folder through the episode lane, and play from the file', async ({
	page
}) => {
	test.setTimeout(120_000);
	await page.goto('/');
	await page.getByRole('link', { name: /^ANIME/ }).click();
	await page.locator('.grid .tile', { hasText: 'Kōri no Shiro no Majo' }).click();
	await expect(page).toHaveURL(/\/series\/\d+/);
	const seriesUrl = page.url();
	const dl = page.locator('.dl-row');
	await expect(dl).toContainText('4 unwatched episodes not downloaded');
	await dl.locator('.lcs.inline').getByRole('button', { name: 'FIRST 4' }).click();
	const list = page.getByRole('region', { name: 'Episodes' });
	const first = list.locator('.entry', { hasText: 'The First Snow' });
	await expect(first.locator('.status')).toHaveText(/QUEUED|DOWNLOADING|IMPORTING/);

	// The queue screen gives episodes their own lane.
	await page.goto('/downloads');
	await expect(page.locator('body')).toContainText(/EPISODES|NOTHING QUEUED/);

	// ffmpeg muxes each through the episode lane, and each attaches as it's
	// written: no scan is asked for.
	await expect(async () => {
		await page.goto(seriesUrl);
		await expect(first.locator('.status')).toHaveText(/KB|MB/, { timeout: 1000 });
	}).toPass({ timeout: 90_000 });
	await expect(page.locator('.file-meta')).toContainText('DOWNLOADED');

	// A downloaded copy always wins: it plays from the file, subtitles and all.
	await first.locator('.entry-btn').click();
	const player = page.locator('.player');
	await expect(player.locator('.subs .line')).toHaveText('There is a town past this ridge.', {
		timeout: 20_000
	});
	// This case runs in the browse project's portrait tablet, whose settings
	// are the Controls section's `EN` beside ▶: the picture's own bar
	// cell, `EN SUBS · 180P · 1×`, lies under that section, and there is no
	// `EN · …` to wait on. Paused first with the player's own key, so a slow
	// run can't reach the 8 s clip's end.
	await page.keyboard.press('Space');
	await page.waitForFunction(() => document.querySelector('video')?.paused === true);
	// The stream cell draws `EN` and is named with both values and what it opens.
	const stream = page
		.getByRole('region', { name: 'Controls' })
		.getByRole('button', { name: /^Playback settings, English subtitles, \d+P$/ });
	await expect(stream).toHaveText('EN');
	await stream.click();
	await expect(
		page.getByRole('dialog', { name: 'Playback settings' }).locator('.li.on')
	).toContainText('DOWNLOADED');
});
