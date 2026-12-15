import Database from 'better-sqlite3';
import type { Page } from '@playwright/test';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from './fixtures';
import { ANIME_SOURCE, hostsRefuse, resetEngine } from './browse-world';

/**
 * A server whose host turned the video away says why (doc/ANIME.md, "Servers
 * fail all the time"): in the notice as the player moves on, in the settings
 * sheet after it, in NO SERVER's prose when none is left, and on
 * `/downloads`. CHOOSE is reached by the keyboard, and stays while it is
 * focused. Runs in `browse`, whose fake engine answers with two such servers
 * for an episode named to `/__hostfail`: one refuses inside the `<video>`, the
 * other is over its limit inside hls.js. The remote's half is
 * `tv-player-host-refused.e2e.ts`.
 *
 * Each case plays an episode of a series of its own, written here and deleted
 * after, in incognito, and the engine is reset: the server keeps an episode's
 * videos for ten minutes (`browse-player-no-server.e2e.ts` says more).
 */
test.describe.configure({ mode: 'serial' });

function db(): Database.Database {
	const dir = process.env.TMPDIR!;
	const file = readdirSync(dir).find((f) => /^tsundoku-e2e-browse-.*\.sqlite$/.test(f));
	if (!file) throw new Error(`no browse database in ${dir}`);
	return new Database(join(dir, file));
}

/**
 * An entry's id far above the table's own. SQLite gives a deleted row's id out
 * again, and the server keeps an episode's videos by it for ten minutes: the
 * next series written, here or in another spec, would play this one's.
 */
const ownId = () => 1_000_000_000 + Math.floor(Math.random() * 1_000_000_000);

const made: number[] = [];
/** A library series of one episode no other spec reaches. */
function episode(slug: string): { series: number; entry: number; url: string } {
	const d = db();
	try {
		const root = (d.prepare(`SELECT id FROM roots WHERE name = 'Library'`).get() as { id: number })
			.id;
		const now = Date.now();
		// Fresh addresses each run of a case: what the server kept of the last one is not this one's.
		const key = `${slug}-${now}`;
		const series = Number(
			d
				.prepare(
					`INSERT INTO series (root_id, title, kind, source, status, added_at, indexed_at, origin_key, in_library)
					VALUES (?, ?, 'anime', 'AnimePahe', 'ongoing', ?, ?, ?, 1)`
				)
				.run(root, `Host ${slug}`, now, now, `aniyomi:${ANIME_SOURCE.id}:/show/${key}`)
				.lastInsertRowid
		);
		made.push(series);
		const url = `/ep/${key}-1`;
		const entry = Number(
			d
				.prepare(
					`INSERT INTO entries (id, series_id, position, label, added_at, season, episode_number, available, source_url)
					VALUES (?, ?, 1, 'Ep. 1', ?, 1, 1, 0, ?)`
				)
				.run(ownId(), series, now, url).lastInsertRowid
		);
		return { series, entry, url };
	} finally {
		d.close();
	}
}

test.beforeEach(async ({ page, baseURL }) => {
	await page.context().addCookies([{ name: 'tsundoku_incognito', value: '1', url: baseURL! }]);
});
test.afterEach(async () => {
	await resetEngine();
});
test.afterAll(() => {
	const d = db();
	try {
		for (const id of made) {
			d.prepare(`DELETE FROM download_queue WHERE series_id = ?`).run(id);
			d.prepare(`DELETE FROM entries WHERE series_id = ?`).run(id);
			d.prepare(`DELETE FROM series WHERE id = ?`).run(id);
		}
	} finally {
		d.close();
	}
});

const notice = (page: Page) => page.locator('.panel.servers');
const rowOf = (page: Page, n: number) =>
	notice(page)
		.locator('.srow')
		.nth(n - 1);

/**
 * Opens the episode and hands back the navigation unawaited: the notice is up
 * for 4 s, and a `goto` that waits for a quiet network can spend them.
 */
async function play(page: Page, slug: string, clip = true) {
	const ep = episode(slug);
	await hostsRefuse(ep.url, clip);
	const opened = page.goto(`/read/${ep.entry}`);
	// The navigation's own failure is the case's, whenever it is awaited.
	opened.catch(() => undefined);
	return { ...ep, opened };
}

/** The clip plays (it is 8 s), so the player is on the server that answers. */
const onTheClip = (page: Page) =>
	expect
		.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.duration), {
			timeout: 15_000
		})
		.toBeGreaterThan(7);

test('the notice says what each host did, and the sheet still does once it has gone', async ({
	page
}) => {
	const { opened } = await play(page, 'says');
	await expect(notice(page)).toContainText('SERVER 2 STOPPED SENDING');
	await expect(rowOf(page, 1).locator('.why')).toHaveText('HOST REFUSED');
	await expect(rowOf(page, 2).locator('.why')).toHaveText('HOST OVER LIMIT');
	await expect(rowOf(page, 1)).toContainText('STOPPED AT 0:00');
	await expect(rowOf(page, 3).locator('.why')).toHaveCount(0);
	await opened;
	await onTheClip(page);
	// Nothing holds it, so it goes by itself.
	await expect(notice(page)).toHaveCount(0);

	await page.getByRole('button', { name: /^Playback settings/ }).click();
	const server = (name: string) => page.locator('.sheet .li', { hasText: name });
	await expect(server('ROSEBAY')).toContainText('STOPPED 0:00 · HOST REFUSED');
	await expect(server('TIDEWATER')).toContainText('STOPPED 0:00 · HOST OVER LIMIT');
	await expect(server('KWIK')).toContainText('● PLAYING');
});

test('the reasons fit a phone, in the notice and in the sheet', async ({ page }) => {
	await page.setViewportSize({ width: 360, height: 740 });
	const { opened } = await play(page, 'phone');
	await expect(rowOf(page, 2).locator('.why')).toHaveText('HOST OVER LIMIT');
	const fits = await notice(page).evaluate((panel) => {
		const box = panel.getBoundingClientRect();
		return [...panel.querySelectorAll<HTMLElement>('.srow')].map((row) => {
			const r = row.getBoundingClientRect();
			// The text's own boxes, by line: a wrap draws two where one was meant.
			const lines = (el: Element) => {
				const range = document.createRange();
				range.selectNodeContents(el);
				return new Set([...range.getClientRects()].map((b) => Math.round(b.top))).size;
			};
			return {
				inside: r.left >= box.left && r.right <= box.right && row.scrollWidth <= row.clientWidth,
				// Nothing drawn over it: upright, the controls lie under the picture.
				seen: row.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)),
				tall: row.scrollHeight <= row.clientHeight,
				reason: [...row.querySelectorAll('.r span')].map(lines)
			};
		});
	});
	expect(fits).toEqual([
		{ inside: true, seen: true, tall: true, reason: [1, 1] },
		{ inside: true, seen: true, tall: true, reason: [1, 1] },
		{ inside: true, seen: true, tall: true, reason: [] }
	]);
	// The seek bar above it stays the finger's, its whole row.
	const bar = (await page.locator('.pscrub').boundingBox())!;
	expect((await notice(page).boundingBox())!.y).toBeGreaterThanOrEqual(bar.y + bar.height);
	// With no room for every row they scroll, and CHOOSE is still there to press.
	await page.setViewportSize({ width: 360, height: 520 });
	await expect(notice(page).getByRole('button', { name: 'CHOOSE' })).toBeInViewport({ ratio: 1 });
	await notice(page).getByRole('button', { name: 'CHOOSE' }).click();
	await page.setViewportSize({ width: 360, height: 740 });
	await opened;
	const rows = page.locator('.sheet .li.off');
	await expect(rows).toHaveCount(2);
	expect(
		await rows.evaluateAll((els) =>
			els.map((el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight)
		)
	).toEqual([true, true]);
});

test('NO SERVER says why when every host turned the video away', async ({ page }) => {
	const { opened } = await play(page, 'none', false);
	await opened;
	const prose = page.locator('.player .imid .prose');
	await expect(prose).toContainText(
		'none of them sent video: 1 was refused by its host and 1 has a host over its limit. TRY AGAIN'
	);
	await expect(page.locator('.player .imid')).toContainText('NO SERVER ANSWERED');
	// The same reasons after TRY AGAIN, asked of the hosts again.
	await page.locator('.player .icells').getByRole('button', { name: 'TRY AGAIN' }).click();
	await expect(page.locator('.player .imid')).toContainText('NO SERVER ANSWERED');
	await expect(prose).toContainText('1 was refused by its host and 1 has a host over its limit');
});

test('with NEVER LOWER on, NOTHING KEEPS THE QUALITY says why every host turned the video away', async ({
	page
}) => {
	await page.addInitScript(() => localStorage.setItem('tsundoku:anime:keep', 'true'));
	const asked: string[] = [];
	page.on('request', (r) => {
		if (/\/api\/anime\/(media|episode)\//.test(r.url()))
			asked.push(new URL(r.url()).pathname + new URL(r.url()).search);
	});
	const { opened } = await play(page, 'keeps', false);
	await opened;
	const panel = page.locator('.player .imid');
	const prose = panel.locator('.prose');
	await expect(panel).toContainText('NOTHING KEEPS THE QUALITY');
	await expect(prose).toContainText(
		'NEVER LOWER is on, so it waits at 360P rather than drop to what the source offers. None of its servers sent video: 1 was refused by its host and 1 has a host over its limit.'
	);
	// The path that holds reasons: the fresh list was attached and both of its
	// servers failed again (a refused fresh list would leave none, since a
	// fresh list starts the count over).
	const fresh = asked.findIndex((u) => u.endsWith('/videos?fresh=1'));
	expect(fresh).toBeGreaterThan(0);
	expect(
		asked.slice(fresh + 1).filter((u) => /\/media\/[^/]+$/.test(u)).length
	).toBeGreaterThanOrEqual(2);
	// The same reasons after TRY AGAIN, asked of the hosts again.
	await page.locator('.player .icells').getByRole('button', { name: 'TRY AGAIN' }).click();
	await expect(panel).toContainText('NOTHING KEEPS THE QUALITY');
	await expect(prose).toContainText(
		'None of its servers sent video: 1 was refused by its host and 1 has a host over its limit.'
	);
});

test('the keyboard reaches CHOOSE, which waits for as long as it has focus', async ({ page }) => {
	const { opened } = await play(page, 'keys');
	const choose = notice(page).getByRole('button', { name: 'CHOOSE' });
	await expect(notice(page)).toContainText('SERVER 2 STOPPED SENDING');
	const shown = Date.now();
	await expect(async () => {
		await page.keyboard.press('Tab');
		await expect(choose).toBeFocused({ timeout: 50 });
	}).toPass({ intervals: [0], timeout: 3500 });
	await opened;
	await onTheClip(page);
	// Well past its 4 s, it is still there to be pressed, and says the move landed.
	await expect.poll(() => Date.now() - shown, { timeout: 10_000 }).toBeGreaterThan(5500);
	await expect(choose).toBeFocused();
	await expect(rowOf(page, 3)).toContainText('PLAYING');
	await expect(rowOf(page, 1).locator('.why')).toHaveText('HOST REFUSED');
	await page.keyboard.press('Enter');
	await expect(page.locator('.sheet .li', { hasText: 'ROSEBAY' })).toContainText('HOST REFUSED');
	await expect(notice(page)).toHaveCount(0);
});

test('a notice past its time goes when focus leaves it', async ({ page }) => {
	const { opened } = await play(page, 'leaves');
	const choose = notice(page).getByRole('button', { name: 'CHOOSE' });
	await expect(notice(page)).toContainText('SERVER 2 STOPPED SENDING');
	const shown = Date.now();
	await choose.focus();
	await opened;
	await expect.poll(() => Date.now() - shown, { timeout: 10_000 }).toBeGreaterThan(5500);
	await expect(notice(page)).toBeVisible();
	await page.keyboard.press('Tab');
	// At once, and by this: the 8 s clip's end would take it away too.
	await expect(notice(page)).toHaveCount(0, { timeout: 1000 });
	expect(await page.locator('video').evaluate((v: HTMLVideoElement) => v.ended)).toBe(false);
});

test('/downloads says why an episode failed at its host', async ({ page }) => {
	const ep = episode('queue');
	const d = db();
	try {
		d.prepare(
			`INSERT INTO download_queue (entry_id, series_id, position, state, tries, failure, error, queued_at)
			VALUES (?, ?, 1, 'failed', 3, 'source', 'TIDEWATER · THE HOST IS OVER ITS LIMIT · TRY LATER', ?)`
		).run(ep.entry, ep.series, Date.now());
	} finally {
		d.close();
	}
	await page.setViewportSize({ width: 360, height: 740 });
	await page.goto('/downloads');
	const line = page.locator('.fail', { hasText: 'Host queue' }).locator('.f-m');
	await expect(line).toHaveText('FAILED · THE HOST IS OVER ITS LIMIT · TRY LATER · 3 TRIES');
	// All of it is drawn: a phone gives it more lines rather than an ellipsis.
	expect(
		await line.evaluate((el) => [el.scrollWidth <= el.clientWidth, getComputedStyle(el).whiteSpace])
	).toEqual([true, 'normal']);
});
