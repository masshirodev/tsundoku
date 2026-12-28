import Database from 'better-sqlite3';
import { execFileSync } from 'node:child_process';
import { readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { devices, type Locator, type Page, type Route } from '@playwright/test';
import { expect, test } from './fixtures';
import { sizeWord } from '../src/lib/library/highlights';

/**
 * MARK IN, MARK OUT and KEEP in the player (doc/HIGHLIGHTS.md, "Clips";
 * Anime.dc.html). Runs in `browse`, where a real 8 s clip is served through the
 * engine's proxy, so KEEP drives real ffmpeg end to end; the lane's own failure
 * shapes are `highlights-clips-db.spec.ts`'s, on a stand-in HLS server. Its own
 * episode (S2 EP. 5, which no other spec opens), its rows removed after each.
 */
test.use({
	viewport: { width: 1280, height: 800 },
	userAgent: devices['Desktop Chrome'].userAgent,
	hasTouch: false,
	isMobile: false,
	deviceScaleFactor: 1,
	serviceWorkers: 'block'
});
test.describe.configure({ mode: 'serial', timeout: 90_000 });

function dbPath() {
	const dir = process.env.TMPDIR!;
	const file = readdirSync(dir).find((f) => /^tsundoku-e2e-browse-.*\.sqlite$/.test(f));
	if (!file) throw new Error(`no browse database in ${dir}`);
	return join(dir, file);
}
function episodeId(): number {
	const db = new Database(dbPath(), { readonly: true });
	try {
		return (
			db
				.prepare(
					`SELECT e.id FROM entries e JOIN series s ON s.id = e.series_id
					WHERE s.title = 'Tsukiakari no Ryokōsha' AND e.season = 2 AND e.episode_number = 5`
				)
				.get() as { id: number }
		).id;
	} finally {
		db.close();
	}
}
type Row = {
	clip_in: number;
	clip_out: number;
	copy_path: string;
	still_path: string;
	hidden: number;
	copy_bytes: number;
};
function rows(entry: number): Row[] {
	const db = new Database(dbPath(), { readonly: true });
	try {
		return db
			.prepare(
				`SELECT clip_in, clip_out, copy_path, still_path, hidden, copy_bytes FROM highlights WHERE kind = 'clip' AND entry_id = ?`
			)
			.all(entry) as Row[];
	} finally {
		db.close();
	}
}

// In a hook, not at load: `--list` collects this file with no browse world up.
let entry = 0;
test.beforeAll(() => {
	entry = episodeId();
});
test.afterEach(async ({ request }) => {
	// Jobs live in the server's memory for ten minutes, past the rows below: a failure
	// left by one case is otherwise the band the next case's wait is satisfied by.
	const left = (await (await request.get(`/api/highlights/clips?entry=${entry}`)).json()) as {
		id: string;
	}[];
	for (const j of left) await request.delete(`/api/highlights/clips/${j.id}`);
	const db = new Database(dbPath());
	try {
		db.prepare(`DROP TRIGGER IF EXISTS clip_fails_for_this_spec`).run();
		db.prepare(`DELETE FROM highlights WHERE kind = 'clip' AND entry_id = ?`).run(entry);
	} finally {
		db.close();
	}
});

/**
 * The next cut of this episode fails at its last step, in the real lane: ffmpeg
 * runs on the real file and the row refuses. Asked of the database because every
 * other way to fail the job is inside the server, where `page.route` can't reach.
 */
function failingCuts(on: boolean) {
	const db = new Database(dbPath());
	try {
		db.prepare(`DROP TRIGGER IF EXISTS clip_fails_for_this_spec`).run();
		if (on)
			db.exec(`CREATE TRIGGER clip_fails_for_this_spec BEFORE INSERT ON highlights
				WHEN NEW.kind = 'clip' AND NEW.entry_id = ${entry}
				BEGIN SELECT RAISE(ABORT, 'held by the spec'); END`);
	} finally {
		db.close();
	}
}
/** Every word the band says from now on, so a band that came and went is still seen. */
async function recordBand(page: Page) {
	await page.evaluate(() => {
		const seen: string[] = [];
		(window as unknown as { bandSaid: string[] }).bandSaid = seen;
		const note = () => {
			const text = document.querySelector('.clipband')?.textContent?.trim();
			if (text && seen.at(-1) !== text) seen.push(text);
		};
		new MutationObserver(note).observe(document.querySelector('.player')!, {
			subtree: true,
			childList: true,
			characterData: true
		});
	});
}
const bandSaid = (page: Page) =>
	page.evaluate(() => (window as unknown as { bandSaid: string[] }).bandSaid);
/** The POSTs a KEEP or a TRY AGAIN sent, from here on. */
function countPosts(page: Page) {
	const posts: Record<string, unknown>[] = [];
	page.on('request', (r) => {
		if (r.method() === 'POST' && new URL(r.url()).pathname === '/api/highlights/clips')
			posts.push(r.postDataJSON());
	});
	return posts;
}
/** By the keyboard, as someone without a pointer gets there: the page's own tab order. */
async function tabTo(page: Page, target: Locator) {
	for (let i = 0; i < 60; i++) {
		await page.keyboard.press('Tab');
		if (await target.evaluate((el) => el === document.activeElement)) return;
	}
	throw new Error('Tab never reached it');
}
/** The range 1 s to 3 s marked, by the keys. */
async function markOneToThree(page: Page) {
	await at(page, 1);
	await page.keyboard.press('i');
	await at(page, 3);
	await page.keyboard.press('o');
	await expect(cell(page, /^KEEP/)).toHaveText('KEEP 0:02');
}

const bar = (page: Page) => page.locator('.cells');
const cell = (page: Page, name: string | RegExp) => bar(page).getByRole('button', { name });
const band = (page: Page) => page.locator('.clipband');

/** The file is in, paused, with the bar up, so marks land where the test puts the playhead. */
async function open(page: Page) {
	await page.goto(`/read/${entry}`);
	await page.waitForFunction(
		() => {
			const v = document.querySelector('video');
			return !!v && v.duration > 7 && v.readyState >= 2;
		},
		undefined,
		{ timeout: 30_000 }
	);
	await page.evaluate(() => document.querySelector('video')!.pause());
	await expect(page.locator('.player')).toHaveClass(/chrome/);
}
async function at(page: Page, seconds: number) {
	await page.evaluate((t) => {
		document.querySelector('video')!.currentTime = t;
	}, seconds);
	await expect
		.poll(() => page.locator('.scrubrow .e').textContent(), { timeout: 5000 })
		.toBe(`0:${String(Math.floor(seconds)).padStart(2, '0')}`);
	await page.mouse.move(600, 400);
}

test('MARK IN, the range grows, MARK OUT, KEEP: real ffmpeg, a row, and a box on the scrubber', async ({
	page
}) => {
	await open(page);
	await at(page, 1);
	await expect(cell(page, 'Mark in')).toHaveText('MARK IN');
	await cell(page, 'Mark in').click();
	await expect(cell(page, /Mark in at 0:01/)).toHaveText('IN · 0:01');
	await expect(page.locator('.scrubrow .track .in-mark')).toHaveCount(1);

	// A range up: KEEP and ✕, and VOL gives way (A2).
	await at(page, 3);
	await expect(cell(page, /^KEEP/)).toHaveText('KEEP 0:02');
	await expect(cell(page, 'Drop the range')).toBeVisible();
	await expect(page.locator('.vol.desk')).toBeHidden();
	await expect(page.locator('.scrubrow .track .mr')).toHaveCount(1);

	await cell(page, /Mark out/).click();
	await expect(cell(page, /Mark out/)).toHaveText('OUT · 0:03');
	await cell(page, /^KEEP/).click();

	await expect(band(page)).toContainText(/CUTTING|FETCHING|WAITING/);
	await expect(band(page)).toContainText('CLIP KEPT · 0:02', { timeout: 60_000 });
	await expect(band(page).getByRole('link', { name: 'OPEN →' })).toHaveAttribute(
		'href',
		/\/highlights\?open=\d+/
	);
	const row = rows(entry);
	expect(row).toHaveLength(1);
	expect(row[0].clip_in).toBeCloseTo(1, 0);
	expect(row[0].clip_out).toBeCloseTo(3, 0);
	expect(row[0].copy_path).toMatch(/^clips\/\d+\.mkv$/);
	// The range is spent, and the box is solid.
	await expect(cell(page, 'Mark in')).toHaveText('MARK IN');
	await expect(page.locator('.scrubrow .track .kr')).toHaveCount(1);
	await expect(page.locator('.scrubrow .track .kr.dash')).toHaveCount(0);

	// A click on the box seeks to its start (A4).
	await at(page, 6);
	await page.locator('.scrubrow .track .kr').click();
	await expect
		.poll(() => page.evaluate(() => document.querySelector('video')!.currentTime))
		.toBeLessThan(2);
});

test('the keys: I, O and ENTER keep, an out before the in swaps, and ESC drops', async ({
	page
}) => {
	await open(page);
	await at(page, 4);
	await page.keyboard.press('i');
	await at(page, 2);
	await page.keyboard.press('o');
	await expect(cell(page, /^KEEP/)).toHaveText('KEEP 0:02');
	await page.keyboard.press('Escape');
	await expect(cell(page, 'Mark in')).toHaveText('MARK IN');
	await expect(page.locator('.scrubrow .track .mr')).toHaveCount(0);
	// ESC took the range, not the page.
	await expect(page).toHaveURL(new RegExp(`/read/${entry}$`));

	await at(page, 4);
	await page.keyboard.press('i');
	await at(page, 2);
	await page.keyboard.press('o');
	await page.keyboard.press('Enter');
	await expect(band(page)).toContainText('CLIP KEPT · 0:02', { timeout: 60_000 });
	expect(rows(entry)[0].clip_in).toBeCloseTo(2, 0);
	expect(rows(entry)[0].clip_out).toBeCloseTo(4, 0);
});

test('playback carries on while it is cut, and a second KEEP is another job', async ({ page }) => {
	await open(page);
	await at(page, 1);
	await page.keyboard.press('i');
	await at(page, 2);
	await page.keyboard.press('o');
	await page.keyboard.press('Enter');
	await expect(band(page)).toBeVisible();
	await expect.poll(() => page.evaluate(() => document.querySelector('video')!.paused)).toBe(true);
	await page.evaluate(() => document.querySelector('video')!.play());
	await expect.poll(() => page.evaluate(() => document.querySelector('video')!.paused)).toBe(false);
	await page.evaluate(() => document.querySelector('video')!.pause());

	await at(page, 3);
	await page.keyboard.press('i');
	await at(page, 4);
	await page.keyboard.press('o');
	await page.keyboard.press('Enter');
	await expect.poll(() => rows(entry).length, { timeout: 90_000 }).toBe(2);
});

test('leaving the page mid-cut lets the job finish, and the next visit shows the box', async ({
	page
}) => {
	await open(page);
	await at(page, 1);
	await page.keyboard.press('i');
	await at(page, 3);
	await page.keyboard.press('o');
	await page.keyboard.press('Enter');
	await expect(band(page)).toBeVisible();
	await page.goto('/highlights');
	await expect.poll(() => rows(entry).length, { timeout: 60_000 }).toBe(1);
	await open(page);
	await expect(page.locator('.scrubrow .track .kr')).toHaveCount(1);
});

test('NEXT mid-cut carries on too, and the range does not follow to the next episode', async ({
	page
}) => {
	await open(page);
	await at(page, 1);
	await page.keyboard.press('i');
	await at(page, 3);
	await page.keyboard.press('o');
	await page.keyboard.press('Enter');
	await expect(band(page)).toBeVisible();
	await page.keyboard.press('n');
	await page.waitForURL((u) => !u.pathname.endsWith(`/${entry}`));
	await expect(cell(page, 'Mark in')).toHaveText('MARK IN');
	await expect.poll(() => rows(entry).length, { timeout: 60_000 }).toBe(1);
});

test('a failed clip says why, and TRY AGAIN keeps the range and asks afresh', async ({ page }) => {
	await open(page);
	await at(page, 1);
	await page.keyboard.press('i');
	await at(page, 3);
	await page.keyboard.press('o');
	const job = {
		id: 'job1',
		entryId: entry,
		seriesId: 1,
		seriesTitle: 'T',
		entryLabel: 'Ep. 5',
		from: 1,
		to: 3,
		streamed: true,
		step: 'failed',
		percent: 0,
		why: 'stream',
		stoppedAt: 2,
		highlightId: null,
		finishedAt: 1
	};
	const posts: Record<string, unknown>[] = [];
	await page.route('**/api/highlights/clips', async (route: Route) => {
		if (route.request().method() !== 'POST') return route.fallback();
		posts.push(route.request().postDataJSON());
		await route.fulfill({ status: 202, json: job });
	});
	await page.keyboard.press('Enter');
	await expect(band(page)).toContainText(
		"THE CLIP WASN'T MADE · THE STREAM STOPPED ANSWERING AT 0:02"
	);
	// The range stays marked, so trying again needs nothing (A8).
	await expect(cell(page, /^KEEP/)).toHaveText('KEEP 0:02');
	await band(page).getByRole('button', { name: 'TRY AGAIN' }).click();
	await expect.poll(() => posts.length).toBe(2);
	expect(posts[0].fresh).toBe(false);
	expect(posts[1].fresh).toBe(true);
	expect(posts[1].from).toBe(1);
});

for (const [why, words] of [
	['disk', 'NO ROOM ON THE DISK'],
	['down', "THE WORKSTATION ISN'T ANSWERING"]
] as const)
	test(`the band says ${words} (${why})`, async ({ page }) => {
		await open(page);
		await at(page, 1);
		await page.keyboard.press('i');
		await at(page, 2);
		await page.route('**/api/highlights/clips', (route: Route) =>
			route.request().method() === 'POST'
				? route.fulfill({
						status: 202,
						json: {
							id: `j-${why}`,
							entryId: entry,
							seriesId: 1,
							seriesTitle: 'T',
							entryLabel: 'Ep. 5',
							from: 1,
							to: 2,
							streamed: false,
							step: 'failed',
							percent: 0,
							why,
							stoppedAt: null,
							highlightId: null,
							finishedAt: 1
						}
					})
				: route.fallback()
		);
		await page.keyboard.press('Enter');
		await expect(band(page)).toContainText(words);
	});

test('a KEEP nobody answers says the workstation is away, and the range stands', async ({
	page
}) => {
	await open(page);
	await at(page, 1);
	await page.keyboard.press('i');
	await at(page, 2);
	await page.route('**/api/highlights/clips', (route: Route) =>
		route.request().method() === 'POST' ? route.abort() : route.fallback()
	);
	await page.keyboard.press('Enter');
	await expect(band(page)).toContainText("THE CLIP WASN'T MADE · THE WORKSTATION ISN'T ANSWERING");
	await expect(cell(page, /^KEEP/)).toHaveText('KEEP 0:01');
});

test('TRY AGAIN after a real failure: real POST, real poll, and the failure does not come back', async ({
	page
}) => {
	await open(page);
	await markOneToThree(page);
	failingCuts(true);
	await page.keyboard.press('Enter');
	await expect(band(page)).toContainText("THE CLIP WASN'T MADE", { timeout: 60_000 });
	await expect(cell(page, /^KEEP/)).toHaveText('KEEP 0:02');
	failingCuts(false);
	await recordBand(page);
	const posts = countPosts(page);
	await band(page).getByRole('button', { name: 'TRY AGAIN' }).click();
	await expect(band(page)).toContainText('CLIP KEPT · 0:02', { timeout: 60_000 });
	expect(posts).toHaveLength(1);
	expect(posts[0].fresh).toBe(true);
	// Past two of the poll's ticks: it is the poll that brought the failure back.
	await page.waitForTimeout(2300);
	await expect(band(page)).toContainText('CLIP KEPT · 0:02');
	const said = await bandSaid(page);
	expect(said.some((t) => /FETCHING|CUTTING|WAITING/.test(t))).toBe(true);
	expect(said.filter((t) => t.includes("WASN'T MADE"))).toEqual([]);
	expect(rows(entry)).toHaveLength(1);
	await expect(page.locator('.scrubrow .track .kr:not(.dash)')).toHaveCount(1);

	// A reload agrees: the box is there and no failure with it.
	await open(page);
	await expect(page.locator('.scrubrow .track .kr:not(.dash)')).toHaveCount(1);
	await expect(band(page)).toHaveCount(0);
});

test('a poll still in flight when TRY AGAIN was pressed does not bring the failure back', async ({
	page
}) => {
	await open(page);
	await markOneToThree(page);
	const failed = {
		id: 'j-failed',
		entryId: entry,
		seriesId: 1,
		seriesTitle: 'T',
		entryLabel: 'Ep. 5',
		from: 1,
		to: 3,
		streamed: true,
		step: 'failed',
		percent: 0,
		why: 'stream',
		stoppedAt: 2,
		highlightId: null,
		finishedAt: 1
	};
	const working = {
		...failed,
		id: 'j-new',
		step: 'cutting',
		percent: 20,
		why: null,
		stoppedAt: null
	};
	let posts = 0;
	await page.route('**/api/highlights/clips', (route: Route) => {
		if (route.request().method() !== 'POST') return route.fallback();
		return route.fulfill({ status: 202, json: posts++ === 0 ? failed : working });
	});
	let polls = 0;
	// The server, as a poll sent before the retry reached it still sees it.
	await page.route(/\/api\/highlights\/clips\?entry=/, (route: Route) => {
		polls++;
		return route.fulfill({ json: [failed, working] });
	});
	await page.keyboard.press('Enter');
	await expect(band(page)).toContainText("THE CLIP WASN'T MADE");
	await recordBand(page);
	await band(page).getByRole('button', { name: 'TRY AGAIN' }).click();
	await expect(band(page)).toContainText('CUTTING');
	await expect.poll(() => polls, { timeout: 10_000 }).toBeGreaterThan(2);
	await expect(band(page)).toContainText('CUTTING');
	expect((await bandSaid(page)).filter((t) => t.includes("WASN'T MADE"))).toEqual([]);
	await page.unrouteAll({ behavior: 'ignoreErrors' });
});

test('a plain KEEP again after a real failure, no retry, ends on the new clip, and a reload or a second page says so too', async ({
	page
}) => {
	await open(page);
	await markOneToThree(page);
	failingCuts(true);
	await page.keyboard.press('Enter');
	await expect(band(page)).toContainText("THE CLIP WASN'T MADE", { timeout: 60_000 });
	// The failure's dashed box is on the scrubber before the KEEP.
	await expect(page.locator('.scrubrow .track .kr.dash')).toHaveCount(1);
	failingCuts(false);
	await recordBand(page);
	const posts = countPosts(page);
	await cell(page, /^KEEP/).click();
	await expect(band(page)).toContainText('CLIP KEPT · 0:02', { timeout: 60_000 });
	expect(posts.map((p) => p.fresh)).toEqual([false]);
	await page.waitForTimeout(2300);
	await expect(band(page)).toContainText('CLIP KEPT · 0:02');
	expect(rows(entry)).toHaveLength(1);
	// The made clip's solid box, and no dashed one under it: the workstation
	// dropped the failure on the ask, and so does the page.
	await expect(page.locator('.scrubrow .track .kr:not(.dash)')).toHaveCount(1);
	await expect(page.locator('.scrubrow .track .kr.dash')).toHaveCount(0);

	// Within the lane's ten minutes, a new page asks the server what this range
	// came to: the clip, its box, and no failure over it.
	const second = await page.context().newPage();
	for (const p of [page, second]) {
		// The player asks the lane once as it mounts: that answer is the one read.
		const answered = p.waitForResponse(
			(r) => r.request().method() === 'GET' && /\/api\/highlights\/clips\?entry=/.test(r.url())
		);
		await open(p);
		const jobs = (await (await answered).json()) as { step: string }[];
		await expect(p.locator('.scrubrow .track .kr:not(.dash)')).toHaveCount(1);
		await expect(p.locator('.player')).toHaveClass(/chrome/);
		await expect(p.getByText("THE CLIP WASN'T MADE")).toHaveCount(0);
		expect(jobs.map((j) => j.step)).toEqual(['made']);
	}
	await second.close();
});

for (const how of ['no answer', 'a 500'] as const)
	test(`a plain KEEP after a real failure that gets ${how} leaves the failure's dashed box where it was`, async ({
		page
	}) => {
		await open(page);
		await markOneToThree(page);
		failingCuts(true);
		await page.keyboard.press('Enter');
		await expect(band(page)).toContainText("THE CLIP WASN'T MADE", { timeout: 60_000 });
		failingCuts(false);
		await expect(page.locator('.scrubrow .track .kr.dash')).toHaveCount(1);
		// The ask never reaches the workstation, which so still lists the failure:
		// the page lets go of its copy only on an answer.
		await page.route('**/api/highlights/clips', (route: Route) =>
			route.request().method() !== 'POST'
				? route.fallback()
				: how === 'no answer'
					? route.abort()
					: route.fulfill({ status: 500, body: 'held by the spec' })
		);
		const posts = countPosts(page);
		await cell(page, /^KEEP/).click();
		await expect(band(page)).toContainText("THE WORKSTATION ISN'T ANSWERING");
		expect(posts).toHaveLength(1);
		await expect(page.locator('.scrubrow .track .kr.dash')).toHaveCount(1);
		expect(rows(entry)).toHaveLength(0);
	});

test('a second KEEP nobody answers says so over the first clip, and TRY AGAIN cuts the second range', async ({
	page
}) => {
	await open(page);
	await markOneToThree(page);
	await page.keyboard.press('Enter');
	await expect(band(page)).toContainText('CLIP KEPT · 0:02', { timeout: 60_000 });
	await expect(page.locator('.scrubrow .track .kr:not(.dash)')).toHaveCount(1);

	await at(page, 4);
	await page.keyboard.press('i');
	await at(page, 6);
	await page.keyboard.press('o');
	await page.route('**/api/highlights/clips', (route: Route) =>
		route.request().method() === 'POST' ? route.abort() : route.fallback()
	);
	await page.keyboard.press('Enter');
	await expect(band(page)).toContainText("THE WORKSTATION ISN'T ANSWERING");
	await expect(band(page)).not.toContainText('CLIP KEPT');
	const again = band(page).getByRole('button', { name: 'TRY AGAIN' });
	await expect(again).toBeVisible();
	await expect(cell(page, /^KEEP/)).toHaveText('KEEP 0:02');

	await page.unroute('**/api/highlights/clips');
	const posts = countPosts(page);
	await again.click();
	await expect.poll(() => rows(entry).length, { timeout: 60_000 }).toBe(2);
	expect(posts).toHaveLength(1);
	expect(posts[0].fresh).toBe(true);
	expect(rows(entry).map((r) => Math.round(r.clip_in))).toEqual([1, 4]);
	await expect(band(page)).toContainText('CLIP KEPT · 0:02');
});

test('a KEEP nobody answers is not forgotten when the poll for another job answers', async ({
	page
}) => {
	await open(page);
	await markOneToThree(page);
	const working = {
		id: 'j-working',
		entryId: entry,
		seriesId: 1,
		seriesTitle: 'T',
		entryLabel: 'Ep. 5',
		from: 5,
		to: 6,
		streamed: true,
		step: 'cutting',
		percent: 10,
		why: null,
		stoppedAt: null,
		highlightId: null,
		finishedAt: null
	};
	let polls = 0;
	await page.route(/\/api\/highlights\/clips\?entry=/, (route: Route) => {
		polls++;
		return route.fulfill({ json: [working] });
	});
	let sent = 0;
	await page.route('**/api/highlights/clips', (route: Route) => {
		if (route.request().method() !== 'POST') return route.fallback();
		return sent++ === 0 ? route.fulfill({ status: 202, json: working }) : route.abort();
	});
	await page.keyboard.press('Enter');
	await expect(band(page)).toContainText('CUTTING');
	await at(page, 7);
	await page.keyboard.press('i');
	await at(page, 5);
	await page.keyboard.press('o');
	await page.keyboard.press('Enter');
	await expect(band(page)).toContainText("THE WORKSTATION ISN'T ANSWERING");
	const seen = polls;
	await expect.poll(() => polls, { timeout: 10_000 }).toBeGreaterThan(seen + 1);
	await expect(band(page)).toContainText("THE WORKSTATION ISN'T ANSWERING");
	await page.unrouteAll({ behavior: 'ignoreErrors' });
});

for (const [status, words] of [
	[400, "THAT RANGE CAN'T BE KEPT"],
	[403, 'INCOGNITO KEEPS NO CLIPS'],
	[404, 'THE EPISODE IS GONE']
] as const)
	test(`a refused KEEP (${status}) says ${words}, with no TRY AGAIN`, async ({ page }) => {
		await open(page);
		await markOneToThree(page);
		await page.route('**/api/highlights/clips', (route: Route) =>
			route.request().method() === 'POST'
				? route.fulfill({ status, json: { message: 'no' } })
				: route.fallback()
		);
		await page.keyboard.press('Enter');
		await expect(band(page)).toContainText(`THE CLIP WASN'T MADE · ${words}`);
		await expect(band(page)).not.toContainText('WORKSTATION');
		await expect(band(page).getByRole('button', { name: 'TRY AGAIN' })).toHaveCount(0);
		await expect(cell(page, /^KEEP/)).toHaveText('KEEP 0:02');
		// The next KEEP starts clean: its answer is the only word on the band.
		await page.unrouteAll({ behavior: 'ignoreErrors' });
		await page.keyboard.press('Enter');
		await expect(band(page)).toContainText('CLIP KEPT · 0:02', { timeout: 60_000 });
	});

test('ENTER on the focused ✕ drops the range, and starts no cut', async ({ page }) => {
	await open(page);
	await markOneToThree(page);
	const posts = countPosts(page);
	await tabTo(page, cell(page, 'Drop the range'));
	await page.keyboard.press('Enter');
	await expect(cell(page, 'Mark in')).toHaveText('MARK IN');
	await expect(page.locator('.scrubrow .track .mr')).toHaveCount(0);
	expect(posts).toEqual([]);
	expect(rows(entry)).toEqual([]);
});

test('ENTER on the focused TRY AGAIN retries, once', async ({ page }) => {
	await open(page);
	await markOneToThree(page);
	failingCuts(true);
	await page.keyboard.press('Enter');
	await expect(band(page)).toContainText("THE CLIP WASN'T MADE", { timeout: 60_000 });
	failingCuts(false);
	const posts = countPosts(page);
	await tabTo(page, band(page).getByRole('button', { name: 'TRY AGAIN' }));
	await page.keyboard.press('Enter');
	await expect(band(page)).toContainText('CLIP KEPT · 0:02', { timeout: 60_000 });
	expect(posts).toHaveLength(1);
	expect(posts[0].fresh).toBe(true);
});

test('ENTER on a focused transport cell is that cell’s, and the range stands', async ({ page }) => {
	await open(page);
	await markOneToThree(page);
	const posts = countPosts(page);
	await tabTo(page, page.locator('.cells [data-focus-start]'));
	await page.keyboard.press('Enter');
	await expect.poll(() => page.evaluate(() => document.querySelector('video')!.paused)).toBe(false);
	await page.evaluate(() => document.querySelector('video')!.pause());
	await expect(cell(page, /^KEEP/)).toBeVisible();
	expect(posts).toEqual([]);
});

test('ENTER on the focused KEEP keeps, once', async ({ page }) => {
	await open(page);
	await markOneToThree(page);
	const posts = countPosts(page);
	await tabTo(page, cell(page, /^KEEP/));
	await page.keyboard.press('Enter');
	await expect(band(page)).toContainText('CLIP KEPT · 0:02', { timeout: 60_000 });
	expect(posts).toHaveLength(1);
	expect(rows(entry)).toHaveLength(1);
});

test('/highlights says KEEPING while a job is held in progress, and stops when it is done', async ({
	page
}) => {
	let answer: unknown[] = [
		{
			id: 'j-held',
			entryId: entry,
			seriesId: 1,
			seriesTitle: 'T',
			entryLabel: 'Ep. 5',
			from: 1,
			to: 3,
			streamed: true,
			step: 'cutting',
			percent: 40,
			why: null,
			stoppedAt: null,
			highlightId: null,
			finishedAt: null
		}
	];
	await page.route('**/api/highlights/clips', (route: Route) =>
		route.request().method() === 'GET' ? route.fulfill({ json: answer }) : route.fallback()
	);
	await page.goto('/highlights');
	const line = page.locator('[data-keeping]');
	await expect(line).toHaveText('KEEPING · EP. 5 · 0:01–0:03 · 40%');
	answer = [];
	await expect(line).toHaveCount(0, { timeout: 10_000 });
});

test('incognito dims MARK IN with its word, and the server refuses a KEEP', async ({ page }) => {
	await page.goto('/search');
	await page.getByRole('searchbox').fill('/incognito');
	await page.keyboard.press('Enter');
	await page.waitForURL(/\/$/);
	await open(page);
	const mark = cell(page, 'Mark in: INCOGNITO');
	await expect(mark).toHaveText('INCOGNITO');
	await expect(mark).toHaveCSS('opacity', '0.4');
	// aria-disabled keeps a pointer's press out only by its own guard.
	await mark.click({ force: true });
	await expect(page.locator('.scrubrow .track .in-mark')).toHaveCount(0);
	const r = await page.request.post('/api/highlights/clips', {
		data: { entry, from: 1, to: 2 }
	});
	expect(r.status()).toBe(403);
	expect(rows(entry)).toEqual([]);
});

test('offline dims MARK IN with its words', async ({ page, context }) => {
	await open(page);
	await context.setOffline(true);
	await expect(cell(page, 'Mark in: ○ NEEDS THE WORKSTATION')).toHaveText(
		'○ NEEDS THE WORKSTATION'
	);
	await context.setOffline(false);
	await expect(cell(page, 'Mark in')).toHaveText('MARK IN');
});

test('a kept clip’s copy and still are served from the page’s own door', async ({ page }) => {
	await open(page);
	await at(page, 1);
	await page.keyboard.press('i');
	await at(page, 2);
	await page.keyboard.press('o');
	await page.keyboard.press('Enter');
	await expect.poll(() => rows(entry).length, { timeout: 60_000 }).toBe(1);
	const id = /\/(\d+)\.mkv$/.exec(rows(entry)[0].copy_path)![1];
	for (const file of ['copy', 'still'])
		expect((await page.request.get(`/api/highlights/${id}/${file}`)).status(), file).toBe(200);
});

/** A clip of 1 s to 3 s kept by the keys, its made band up: the highlight's id. */
async function keepOneToThree(page: Page): Promise<number> {
	await markOneToThree(page);
	await page.keyboard.press('Enter');
	await expect(band(page)).toContainText('CLIP KEPT · 0:02', { timeout: 60_000 });
	const href = await band(page).getByRole('link', { name: 'OPEN →' }).getAttribute('href');
	return Number(/open=(\d+)/.exec(href ?? '')![1]);
}
const noteSheet = (page: Page) => page.getByRole('dialog', { name: 'Clip note' });
const noteField = (page: Page) => noteSheet(page).getByRole('textbox');
/** The PATCHes the note sheet sent, from here on. */
function countNotes(page: Page) {
	const sent: { url: string; note: unknown }[] = [];
	page.on('request', (r) => {
		if (r.method() === 'PATCH' && /\/api\/highlights\/\d+$/.test(new URL(r.url()).pathname))
			sent.push({ url: r.url(), note: (r.postDataJSON() as { note?: unknown }).note });
	});
	return sent;
}
const videoState = (page: Page) =>
	page.evaluate(() => {
		const v = document.querySelector('video')!;
		return { paused: v.paused, time: v.currentTime, full: !!document.fullscreenElement };
	});

test('NOTE on the made band: the keys are the note’s, the picture waits behind it, and the note is on /highlights', async ({
	page
}) => {
	await open(page);
	const id = await keepOneToThree(page);
	const sent = countNotes(page);
	const posts = countPosts(page);
	// Playing when NOTE is pressed, so closing plays it again.
	await page.evaluate(() => document.querySelector('video')!.play());
	await expect.poll(async () => (await videoState(page)).paused).toBe(false);
	await band(page).getByRole('button', { name: 'NOTE' }).click();
	await expect(noteSheet(page)).toBeVisible();
	await expect(noteField(page)).toBeFocused();
	await expect(noteField(page)).toHaveValue('');
	await expect.poll(async () => (await videoState(page)).paused).toBe(true);
	const before = await videoState(page);

	// Every letter the player reads as a key, a space, ENTER and the arrows.
	await page.keyboard.type('i o f');
	await page.keyboard.press('Enter');
	await page.keyboard.type('IOF m c n');
	for (const k of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']) await page.keyboard.press(k);
	await page.keyboard.press('End');
	await page.keyboard.type(' end');
	await expect(noteField(page)).toHaveValue('i o f\nIOF m c n end');
	// None of them marked, kept, played, sought or went full screen.
	const after = await videoState(page);
	expect(after).toEqual({ ...before, time: after.time });
	expect(after.time).toBeCloseTo(before.time, 1);
	await expect(page.locator('.scrubrow .track .in-mark')).toHaveCount(0);
	await expect(page.locator('.scrubrow .track .mr')).toHaveCount(0);
	expect(posts).toEqual([]);
	expect(sent).toEqual([]);

	// ESC closes the sheet, sends the words, and the episode plays on.
	await page.keyboard.press('Escape');
	await expect(noteSheet(page)).toHaveCount(0);
	await expect.poll(() => sent.length).toBe(1);
	expect(sent[0]).toEqual({
		url: expect.stringMatching(new RegExp(`/api/highlights/${id}$`)),
		note: 'i o f\nIOF m c n end'
	});
	await expect.poll(async () => (await videoState(page)).paused).toBe(false);
	await expect(page).toHaveURL(new RegExp(`/read/${entry}$`));

	await page.goto(`/highlights?open=${id}`);
	await expect(page.locator('#hl-note')).toHaveValue('i o f\nIOF m c n end');
	await page.reload();
	await expect(page.locator('#hl-note')).toHaveValue('i o f\nIOF m c n end');
});

test('NOTE’s ESC closes the sheet and nothing else: the range stays and so does the bar, and a paused episode stays paused', async ({
	page
}) => {
	await open(page);
	const id = await keepOneToThree(page);
	const sent = countNotes(page);
	// A range marked after the clip was made, which ESC on the player would drop.
	await page.keyboard.press('i');
	await expect(page.locator('.scrubrow .track .in-mark')).toHaveCount(1);
	await band(page).getByRole('button', { name: 'NOTE' }).click();
	await expect(noteField(page)).toBeFocused();
	await page.keyboard.type('kept');
	await page.keyboard.press('Escape');
	await expect(noteSheet(page)).toHaveCount(0);
	await expect.poll(() => sent.map((s) => s.note)).toEqual(['kept']);
	expect(sent[0].url).toMatch(new RegExp(`/api/highlights/${id}$`));
	await expect(page.locator('.scrubrow .track .in-mark')).toHaveCount(1);
	await expect(page.locator('.player')).toHaveClass(/chrome/);
	await expect(page).toHaveURL(new RegExp(`/read/${entry}$`));
	expect((await videoState(page)).paused).toBe(true);
	// NOTE again opens on what was saved.
	await band(page).getByRole('button', { name: 'NOTE' }).click();
	await expect(noteField(page)).toHaveValue('kept');
	await noteSheet(page).getByRole('button', { name: 'Close' }).click();
	await expect(noteSheet(page)).toHaveCount(0);
	expect(sent).toHaveLength(1);
});

test('NOTE pressed by ENTER keeps the note field focused, and the letters typed land in it', async ({
	page
}) => {
	await open(page);
	const id = await keepOneToThree(page);
	const before = await videoState(page);
	const sent = countNotes(page);
	const posts = countPosts(page);
	// A key, never a click: the focus layer hands a sheet focus only after a key,
	// so a click is how the cases above missed a sheet losing its own focus.
	const note = band(page).getByRole('button', { name: 'NOTE' });
	await note.focus();
	await page.keyboard.press('Enter');
	await expect(noteSheet(page)).toBeVisible();
	// Two frames: the layer's hand-off runs one frame after the sheet mounts.
	await page.evaluate(
		() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
	);
	await expect(noteField(page)).toBeFocused();
	// Focus that left the field and came back would have saved on the way out.
	expect(sent).toEqual([]);

	await page.keyboard.type('abc');
	await expect(noteField(page)).toHaveValue('abc');
	// None of it reached the player: still paused, no full screen, no new range, no cut.
	const after = await videoState(page);
	expect(after).toEqual({ ...before, time: after.time });
	expect(after.time).toBeCloseTo(before.time, 1);
	await expect(page.locator('.scrubrow .track .in-mark')).toHaveCount(0);
	await expect(page.locator('.scrubrow .track .mr')).toHaveCount(0);
	expect(posts).toEqual([]);

	await page.keyboard.press('Escape');
	await expect(noteSheet(page)).toHaveCount(0);
	await expect.poll(() => sent.map((s) => s.note)).toEqual(['abc']);
	expect(sent[0].url).toMatch(new RegExp(`/api/highlights/${id}$`));
	// The sheet hands focus back to what opened it.
	await expect(note).toBeFocused();
});

test('NOTE whose save fails keeps the words and says so, and a second ✕ lets them go', async ({
	page
}) => {
	await open(page);
	await keepOneToThree(page);
	const sent = countNotes(page);
	await page.route(/\/api\/highlights\/\d+$/, (route) =>
		route.request().method() === 'PATCH'
			? route.fulfill({ status: 500, body: 'held by the spec' })
			: route.fallback()
	);
	await band(page).getByRole('button', { name: 'NOTE' }).click();
	await page.keyboard.type('a line that will not save');
	await noteSheet(page).getByRole('button', { name: 'Close' }).click();
	await expect(noteSheet(page)).toContainText('NOTE NOT SAVED · IT STAYS HERE');
	await expect(noteField(page)).toHaveValue('a line that will not save');
	expect(sent.length).toBeGreaterThan(0);
	await noteSheet(page).getByRole('button', { name: 'Close' }).click();
	await expect(noteSheet(page)).toHaveCount(0);
});

test('NOTE on a series hidden while the sheet is open: the PATCH is a 404 and the words stay', async ({
	page
}) => {
	await open(page);
	const id = await keepOneToThree(page);
	await band(page).getByRole('button', { name: 'NOTE' }).click();
	await page.keyboard.type('hidden since');
	// The row as a HIDE of its series writes it, with reveal off on this page.
	const db = new Database(dbPath());
	try {
		db.prepare(`UPDATE highlights SET hidden = 1 WHERE id = ?`).run(id);
	} finally {
		db.close();
	}
	const answer = page.waitForResponse(
		(r) => r.request().method() === 'PATCH' && r.url().endsWith(`/api/highlights/${id}`)
	);
	await page.keyboard.press('Escape');
	expect((await answer).status()).toBe(404);
	await expect(noteSheet(page)).toContainText('NOTE NOT SAVED · IT STAYS HERE');
	await expect(noteField(page)).toHaveValue('hidden since');
});

/** SAVE CLIP's sheet on /highlights for a clip kept just now (X2). */
async function saveSheet(page: Page, id: number) {
	await page.goto(`/highlights?open=${id}`);
	await page.getByRole('button', { name: 'SAVE CLIP' }).click();
	const sheet = page.getByRole('dialog', { name: 'Save clip' });
	await expect(sheet).toBeVisible();
	await expect(sheet.getByRole('radio', { name: /MP4 · SUBTITLES BURNED IN/ })).toBeVisible();
	return sheet;
}
const probeFile = (path: string) =>
	JSON.parse(
		execFileSync(
			'ffprobe',
			['-v', 'error', '-show_entries', 'stream=codec_type,codec_name', '-of', 'json', path],
			{ stdio: ['ignore', 'pipe', 'ignore'] }
		).toString()
	).streams as { codec_type: string; codec_name: string }[];

test('SAVE CLIP offers the MKV as kept and an MP4 with EN burned in, and saves each', async ({
	page
}) => {
	await open(page);
	const id = await keepOneToThree(page);
	const sheet = await saveSheet(page, id);
	await expect(sheet).toContainText('SAVE CLIP · EP. 5 · 0:02');
	const mkvBytes = rows(entry)[0].copy_bytes;
	const size = sizeWord(mkvBytes);
	await expect(sheet.getByRole('radio', { name: /MKV · SUBTITLES AS TRACKS/ })).toContainText(
		`The clip as kept. Every track; a player turns them on and off. ${size}.`
	);
	await expect(sheet.getByRole('radio', { name: /MP4 · SUBTITLES BURNED IN/ })).toContainText(
		'For sending to someone: plays anywhere'
	);
	const burn = sheet.getByRole('radiogroup', { name: 'Burn in' });
	await expect(burn.getByRole('radio')).toHaveText(['EN', 'NONE']);
	await burn.getByRole('radio', { name: 'EN' }).click();
	await expect(burn.getByRole('radio', { name: 'EN' })).toHaveAttribute('aria-checked', 'true');
	await expect(sheet).toContainText('MP4 IS MADE ON THE WORKSTATION');

	const asked = page.waitForRequest((r) => /\/api\/highlights\/\d+\/mp4\?burn=0$/.test(r.url()));
	const download = page.waitForEvent('download', { timeout: 60_000 });
	await sheet.getByRole('button', { name: /^SAVE .*\.MP4$/ }).click();
	await asked;
	const d = await download;
	expect(d.suggestedFilename()).toBe('tsukiakari-no-ryokosha-ep05-001.mp4');
	const mp4 = join(process.env.TMPDIR!, `save-clip-${id}.mp4`);
	await d.saveAs(mp4);
	try {
		const s = probeFile(mp4);
		expect(
			s.map((x) => `${x.codec_type}:${x.codec_name}`).filter((x) => x.startsWith('video'))
		).toEqual(['video:h264']);
		expect(s.some((x) => x.codec_type === 'subtitle')).toBe(false);
	} finally {
		rmSync(mp4, { force: true });
	}
	await expect(sheet).toContainText('SAVED · TSUKIAKARI-NO-RYOKOSHA-EP05-001.MP4');

	// MKV still saves the clip itself.
	await sheet.getByRole('radio', { name: /MKV · SUBTITLES AS TRACKS/ }).click();
	const mkv = page.waitForEvent('download');
	await sheet.getByRole('link', { name: /^SAVE .*\.MKV$/ }).click();
	expect((await mkv).suggestedFilename()).toBe('tsukiakari-no-ryokosha-ep05-001.mkv');
});

test('inside the phone app on a computer’s page, the MP4 goes through the app’s door, not a download', async ({
	page
}) => {
	/**
	 * The app's door as SaveDoor.kt answers it, copied from
	 * tests/library-save-flow.e2e.ts: the six calls, the pieces kept for Node
	 * to read, a sheet that saves to Downloads under the name asked for. It
	 * differs from the app in that its sheet answers at once and it writes to
	 * no disk.
	 */
	const app = {
		ops: [] as string[],
		pieces: [] as Buffer[],
		whole: [] as Buffer[],
		sheets: [] as string[]
	};
	await page.exposeBinding('__saveSays', (_s, op: string, args: string[]) => {
		app.ops.push(op);
		switch (op) {
			case 'save-about':
				return JSON.stringify({ model: 'Pixel 8', free: 41_000_000_000 });
			case 'save-begin':
				app.pieces = [];
				return 'OK\nthe-save';
			case 'save-piece':
				if (args[0] !== 'the-save' || Number(args[1]) !== app.pieces.length)
					return 'ERR out of order';
				app.pieces.push(Buffer.from(args[2], 'base64'));
				return 'OK';
			case 'save-done':
				if (Number(args[1]) !== app.pieces.length) return 'ERR out of order';
				app.whole.push(Buffer.concat(app.pieces));
				return 'OK';
			case 'save-sheet':
				app.sheets.push(args[1]);
				return `SAVED\ndownloads\n${args[1]}`;
			default:
				return op.startsWith('save-') ? 'OK' : '';
		}
	});
	await page.addInitScript(() => {
		const w = window as unknown as {
			__saveSays: (op: string, args: string[]) => Promise<string>;
		};
		const port = {
			onmessage: null as ((e: { data: string }) => void) | null,
			postMessage(text: string) {
				const [id, op, ...args] = text.split('\u0001');
				void w
					.__saveSays(op, args)
					.then((said) => port.onmessage?.({ data: `${id}\u0001${said}` }));
			}
		};
		Object.assign(window, { tsundokuSave: port });
	});
	let downloads = 0;
	page.on('download', () => downloads++);
	await open(page);
	const id = await keepOneToThree(page);
	const sheet = await saveSheet(page, id);
	await sheet.getByRole('radio', { name: /MP4 · SUBTITLES BURNED IN/ }).click();
	await sheet
		.getByRole('radiogroup', { name: 'Burn in' })
		.getByRole('radio', { name: 'NONE' })
		.click();
	await sheet.getByRole('button', { name: /^SAVE .*\.MP4$/ }).click();
	await expect
		.poll(() => app.sheets, { timeout: 60_000 })
		.toEqual(['tsukiakari-no-ryokosha-ep05-001.mp4']);
	const made = app.ops.filter((op) => op !== 'save-about');
	expect(made[0]).toBe('save-begin');
	expect(made.slice(-2)).toEqual(['save-done', 'save-sheet']);
	expect(made.slice(1, -2).every((op) => op === 'save-piece')).toBe(true);
	// The bytes handed over are the whole MP4.
	const mp4 = join(process.env.TMPDIR!, `save-clip-door-${id}.mp4`);
	writeFileSync(mp4, app.whole[0]);
	try {
		const s = probeFile(mp4);
		expect(
			s.map((x) => `${x.codec_type}:${x.codec_name}`).filter((x) => x.startsWith('video'))
		).toEqual(['video:h264']);
	} finally {
		rmSync(mp4, { force: true });
	}
	await expect(sheet).toContainText('SAVED · TSUKIAKARI-NO-RYOKOSHA-EP05-001.MP4');
	expect(downloads).toBe(0);
});

test('on a desktop whose browser can share a file, SAVE still downloads the MP4 and shares nothing', async ({
	page
}) => {
	await page.addInitScript(() => {
		const shared: unknown[] = [];
		(window as unknown as { shared: unknown[] }).shared = shared;
		// Desktop Chrome, Edge and Safari answer true for a video file.
		Object.defineProperty(navigator, 'canShare', {
			configurable: true,
			value: (d: { files?: File[] }) => !!d.files?.length
		});
		Object.defineProperty(navigator, 'share', {
			configurable: true,
			value: async (d: { files?: File[] }) => {
				shared.push((d.files ?? []).map((f) => f.name));
			}
		});
	});
	await open(page);
	const id = await keepOneToThree(page);
	const sheet = await saveSheet(page, id);
	await sheet.getByRole('radio', { name: /MP4 · SUBTITLES BURNED IN/ }).click();
	await sheet
		.getByRole('radiogroup', { name: 'Burn in' })
		.getByRole('radio', { name: 'NONE' })
		.click();
	const download = page.waitForEvent('download', { timeout: 60_000 });
	await sheet.getByRole('button', { name: /^SAVE .*\.MP4$/ }).click();
	expect((await download).suggestedFilename()).toBe('tsukiakari-no-ryokosha-ep05-001.mp4');
	await expect(sheet).toContainText('SAVED · TSUKIAKARI-NO-RYOKOSHA-EP05-001.MP4');
	expect(await page.evaluate(() => (window as unknown as { shared: unknown[] }).shared)).toEqual(
		[]
	);
});

test('a hidden series’ MP4 is the same 404 as its copy', async ({ page }) => {
	await open(page);
	const id = await keepOneToThree(page);
	expect((await page.request.get(`/api/highlights/${id}/mp4`)).status()).toBe(200);
	const db = new Database(dbPath());
	try {
		db.prepare(`UPDATE highlights SET hidden = 1 WHERE id = ?`).run(id);
	} finally {
		db.close();
	}
	for (const path of [
		`/api/highlights/${id}/copy`,
		`/api/highlights/${id}/mp4`,
		`/api/highlights/${id}/mp4?burn=none`
	])
		expect((await page.request.get(path)).status(), path).toBe(404);
});

/**
 * A phone held upright (A10): the marking row is a row of its own under the
 * scrubber, above what scrolls, and leaves the bar above the picture, FULL
 * included, to its own presses. Measured by what the browser drew.
 */
test.describe('on a phone held upright', () => {
	test.use({
		viewport: { width: 390, height: 844 },
		userAgent: devices['Pixel 7'].userAgent,
		hasTouch: true,
		isMobile: true
	});

	test('the marking row sits under the scrubber, FULL stays pressable, and its cells mark', async ({
		page
	}) => {
		await page.goto(`/read/${entry}`);
		await page.waitForFunction(
			() => {
				const v = document.querySelector('video');
				return !!v && v.duration > 7 && v.readyState >= 2;
			},
			undefined,
			{ timeout: 30_000 }
		);
		await page.evaluate(() => document.querySelector('video')!.pause());
		const box = (sel: string) =>
			page.locator(sel).evaluate((n) => {
				const r = n.getBoundingClientRect();
				return { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
			});
		const [bar, scrub, marks, body] = await Promise.all(
			['.pbar', '.pscrub', '.pmarks', '.pbody'].map(box)
		);
		// In A10's order, each row starting where the one above ends.
		expect(marks.top).toBeCloseTo(scrub.bottom, 0);
		expect(body.top).toBeCloseTo(marks.bottom, 0);
		expect(marks.top).toBeGreaterThan(bar.bottom);
		// The bar's cells are its own: the point under FULL is FULL.
		const full = page
			.getByRole('region', { name: 'Controls' })
			.getByRole('button', { name: 'FULL' });
		const f = (await full.boundingBox())!;
		expect(
			await page.evaluate(
				([x, y]) => document.elementFromPoint(x, y)?.textContent?.trim() ?? '',
				[f.x + f.width / 2, f.y + f.height / 2]
			)
		).toBe('FULL');

		const row = page.locator('.pmarks');
		await page.evaluate(() => (document.querySelector('video')!.currentTime = 1));
		await expect(page.locator('.pscrub')).toContainText('0:01');
		await row.getByRole('button', { name: 'MARK IN' }).tap();
		await expect(row.getByRole('button', { name: 'Drop the range' })).toHaveText('IN · 0:01');
		await page.evaluate(() => (document.querySelector('video')!.currentTime = 3));
		await expect(page.locator('.pscrub')).toContainText('0:03');
		await row.getByRole('button', { name: 'MARK OUT' }).tap();
		await expect(row.getByRole('button', { name: /^KEEP/ })).toHaveText('KEEP 0:02');
		await expect(row.getByRole('button', { name: /^KEEP/ })).toBeEnabled();
		// ✕ is the IN cell pressed again.
		await row.getByRole('button', { name: 'Drop the range' }).tap();
		await expect(row.getByRole('button', { name: 'MARK IN' })).toBeVisible();
	});
	test('NOTE on the made band: the sheet is wholly on screen, over the marking row', async ({
		page
	}) => {
		await page.goto(`/read/${entry}`);
		await page.waitForFunction(
			() => {
				const v = document.querySelector('video');
				return !!v && v.duration > 7 && v.readyState >= 2;
			},
			undefined,
			{ timeout: 30_000 }
		);
		await page.evaluate(() => document.querySelector('video')!.pause());
		const row = page.locator('.pmarks');
		await page.evaluate(() => (document.querySelector('video')!.currentTime = 1));
		await expect(page.locator('.pscrub')).toContainText('0:01');
		await row.getByRole('button', { name: 'MARK IN' }).tap();
		await page.evaluate(() => (document.querySelector('video')!.currentTime = 3));
		await expect(page.locator('.pscrub')).toContainText('0:03');
		await row.getByRole('button', { name: 'MARK OUT' }).tap();
		await row.getByRole('button', { name: /^KEEP/ }).tap();
		await expect(band(page)).toContainText('CLIP KEPT · 0:02', { timeout: 60_000 });
		await band(page).getByRole('button', { name: 'NOTE' }).tap();
		const sheet = page.getByRole('dialog', { name: 'Clip note' });
		await expect(sheet).toBeVisible();
		// Read once it has risen: mid-rise its foot is below the screen.
		await sheet.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
		const box = (await sheet.boundingBox())!;
		const view = page.viewportSize()!;
		expect(box.y).toBeGreaterThanOrEqual(0);
		expect(box.x).toBeGreaterThanOrEqual(0);
		expect(box.y + box.height).toBeLessThanOrEqual(view.height + 0.5);
		expect(box.x + box.width).toBeLessThanOrEqual(view.width + 0.5);
		// Drawn over the marking row: the points of the sheet are the sheet's,
		// and the row's middle is under the scrim, not pressable.
		const hits = await page.evaluate(() => {
			const at = (el: Element) => {
				const r = el.getBoundingClientRect();
				return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
			};
			const sheet = document.querySelector('[aria-label="Clip note"]')!;
			const field = sheet.querySelector('textarea')!;
			const close = sheet.querySelector('button')!;
			const marks = document.querySelector('.pmarks')!;
			return {
				field: at(field) === field,
				close: at(close) === close,
				marks: !!at(marks)?.closest('.pmarks')
			};
		});
		expect(hits).toEqual({ field: true, close: true, marks: false });
		await sheet.getByRole('textbox').fill('from the phone');
		await sheet.getByRole('button', { name: 'Close' }).tap();
		await expect(sheet).toHaveCount(0);
	});
	test('SAVE CLIP’s MP4 goes to the share sheet as one video/mp4 file with its name', async ({
		page
	}) => {
		await page.addInitScript(() => {
			const shared: { name: string; type: string; size: number }[][] = [];
			(window as unknown as { shared: typeof shared }).shared = shared;
			Object.defineProperty(navigator, 'canShare', {
				configurable: true,
				value: (d: { files?: File[] }) => !!d.files?.length
			});
			Object.defineProperty(navigator, 'share', {
				configurable: true,
				value: async (d: { files?: File[] }) => {
					shared.push((d.files ?? []).map((f) => ({ name: f.name, type: f.type, size: f.size })));
				}
			});
		});
		// The clip is kept through the lane's own door, as the desktop does.
		const r = await page.request.post('/api/highlights/clips', { data: { entry, from: 1, to: 3 } });
		expect(r.status()).toBeLessThan(300);
		await expect.poll(() => rows(entry).length, { timeout: 60_000 }).toBe(1);
		const id = Number(/(\d+)\.mkv$/.exec(rows(entry)[0].copy_path)![1]);
		const sheet = await saveSheet(page, id);
		await sheet
			.getByRole('radiogroup', { name: 'Burn in' })
			.getByRole('radio', { name: 'NONE' })
			.tap();
		await sheet.getByRole('button', { name: /^SAVE .*\.MP4$/ }).tap();
		await expect
			.poll(() => page.evaluate(() => (window as unknown as { shared: unknown[] }).shared), {
				timeout: 60_000
			})
			.toEqual([
				[
					{
						name: 'tsukiakari-no-ryokosha-ep05-001.mp4',
						type: 'video/mp4',
						size: expect.any(Number)
					}
				]
			]);
		const [[file]] = (await page.evaluate(
			() => (window as unknown as { shared: { size: number }[][] }).shared
		)) as { size: number }[][];
		expect(file.size).toBeGreaterThan(1000);
	});
});
