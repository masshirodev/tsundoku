import Database from 'better-sqlite3';
import type { Page } from '@playwright/test';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from './fixtures';
import { ANIME_SOURCE, BROWSE_PORT, hostsRefuse } from './browse-world';

/**
 * CHOOSE on a server's notice, by a remote alone (doc/ANIME.md, "Servers fail
 * all the time"): ↑ reaches it while the notice is up, with the bar hidden or
 * shown, the notice waits while it has the pad, and the sheet it opens says
 * what each host did and plays the server chosen. The words themselves, and
 * the keyboard's way, are `browse-player-host-refused.e2e.ts`'s.
 *
 * In `tv` for the pad, against the browse world's server and fake engine, in
 * incognito, on a series of its own: that engine is shared with `browse`,
 * whose specs reset it whenever they like, so the episode is named to
 * `/__hostfail` again as each list of its videos is asked for.
 */
const BROWSE = `http://localhost:${BROWSE_PORT}`;
test.use({ baseURL: BROWSE });
// As tv-player.e2e.ts: a loaded box spends 30 s on the player's own waits.
test.describe.configure({ timeout: 90_000 });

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
test.afterAll(() => {
	const d = db();
	try {
		for (const id of made) {
			d.prepare(`DELETE FROM entries WHERE series_id = ?`).run(id);
			d.prepare(`DELETE FROM series WHERE id = ?`).run(id);
		}
	} finally {
		d.close();
	}
});

/** Plays an episode of its own series whose first two servers' hosts turn it away. */
async function play(page: Page, slug: string): Promise<{ opened: Promise<unknown> }> {
	const d = db();
	let entry: number;
	const now = Date.now();
	const id = ownId();
	const url = `/ep/${slug}-${id}-1`;
	try {
		const root = (d.prepare(`SELECT id FROM roots WHERE name = 'Library'`).get() as { id: number })
			.id;
		const series = Number(
			d
				.prepare(
					`INSERT INTO series (root_id, title, kind, source, status, added_at, indexed_at, origin_key, in_library)
					VALUES (?, ?, 'anime', 'AnimePahe', 'ongoing', ?, ?, ?, 1)`
				)
				.run(root, `TV Host ${slug}`, now, now, `aniyomi:${ANIME_SOURCE.id}:/show/${slug}-${id}`)
				.lastInsertRowid
		);
		made.push(series);
		entry = Number(
			d
				.prepare(
					`INSERT INTO entries (id, series_id, position, label, added_at, season, episode_number, available, source_url)
					VALUES (?, ?, 1, 'Ep. 1', ?, 1, 1, 0, ?)`
				)
				.run(id, series, now, url).lastInsertRowid
		);
	} finally {
		d.close();
	}
	await page.context().addCookies([{ name: 'tsundoku_incognito', value: '1', url: BROWSE }]);
	// The clip is 8 s: ten times slower, it doesn't end under the presses.
	await page.addInitScript(() => {
		const start = HTMLMediaElement.prototype.play;
		HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
			this.playbackRate = 0.1;
			return start.call(this);
		};
	});
	await page.route('**/api/anime/episode/*/videos*', async (route) => {
		await hostsRefuse(url);
		await route.continue();
	});
	// Not awaited here: the notice is up for 4 s, and a quiet network can take them.
	const opened = page.goto(`/read/${entry}`);
	opened.catch(() => undefined);
	return { opened };
}

const notice = (page: Page) => page.locator('.panel.servers');
const choose = (page: Page) => notice(page).getByRole('button', { name: 'CHOOSE' });
const player = (page: Page) => page.locator('.player');

test('with the bar hidden one ↑ is on CHOOSE, which waits, and a server chosen there plays', async ({
	page
}) => {
	const { opened } = await play(page, 'hidden');
	await expect(notice(page)).toContainText('SERVER 2 STOPPED SENDING');
	const shown = Date.now();
	// BACK puts the bar away, as its own few seconds would.
	await page.keyboard.press('Escape');
	await expect(player(page)).not.toHaveClass(/chrome/);
	await page.keyboard.press('ArrowUp');
	await expect(choose(page)).toBeFocused();
	await opened;
	// Past the notice's 4 s and the bar's: both would have left the mark on nothing.
	await expect.poll(() => Date.now() - shown, { timeout: 15_000 }).toBeGreaterThan(5500);
	await expect(player(page)).not.toHaveClass(/chrome/);
	await expect(choose(page)).toBeFocused();
	await page.keyboard.press('Enter');
	const server = (name: string) => page.locator('.sheet .li', { hasText: name });
	await expect(server('ROSEBAY')).toContainText('HOST REFUSED');
	await expect(server('TIDEWATER')).toContainText('HOST OVER LIMIT');
	await expect(notice(page)).toHaveCount(0);
	// Down the sheet to the server that answers, and OK plays it.
	await expect(page.locator('.sheet :focus')).toHaveCount(1);
	for (let i = 0; i < 12; i++) {
		if (await server('KWIK').evaluate((el) => el === document.activeElement)) break;
		await page.keyboard.press('ArrowDown');
	}
	await expect(server('KWIK')).toBeFocused();
	await page.keyboard.press('Enter');
	await expect(server('KWIK')).toContainText('● PLAYING');
	await expect
		.poll(() =>
			page.locator('video').evaluate((v: HTMLVideoElement) => !v.paused && v.duration > 7)
		)
		.toBe(true);
});

test('with the bar shown ↑ goes past the seek bar to CHOOSE, and BACK puts the notice away and the pad on the bar', async ({
	page
}) => {
	const { opened } = await play(page, 'shown');
	await expect(notice(page)).toContainText('SERVER 2 STOPPED SENDING');
	await expect(player(page)).toHaveClass(/chrome/);
	// The first press finds the bar's start, as on every screen; the next leaves it.
	await page.keyboard.press('ArrowUp');
	await expect(page.locator('.cells .pause')).toBeFocused();
	// ↑ from a cell is always the seek bar (tv-player.e2e.ts), and CHOOSE is above it.
	await page.keyboard.press('ArrowUp');
	await expect(page.locator('.bottom .track')).toBeFocused();
	await page.keyboard.press('ArrowUp');
	await expect(choose(page)).toBeFocused();
	await page.keyboard.press('Escape');
	await expect(notice(page)).toHaveCount(0);
	await expect(page.locator('.cells .pause')).toBeFocused();
	await opened;
});
