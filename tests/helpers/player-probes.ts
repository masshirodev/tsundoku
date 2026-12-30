import type { Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { expect } from '../fixtures';

/**
 * The player's probes, shared by the e2e files that play a downloaded
 * episode on a world of their own (tests/browse-player-languages.e2e.ts in
 * Chromium, tests/browse-player-converted-firefox.e2e.ts in Firefox), so a
 * fix to one reaches both.
 *
 * What they read, and why there:
 *
 * - the page: the `<video>` inside `.player` itself (`currentSrc`,
 *   `currentTime`, its events), the loudest pitch it sends out through an
 *   `AnalyserNode`, the settings sheet's AUDIO row, and the requests a case
 *   collected (`listsAsked`). What plays is the element's own answer, not
 *   the label, since a copy the browser cannot decode plays its picture with
 *   no sound and no error (doc/ANIME.md, "What this device decodes");
 * - the processes: a world's preview's ffmpeg children, by pid from `/proc`
 *   alone and never by a name, since other repositories' ffmpegs run on the
 *   same box (`ffmpegsOf`, `copyRunsOf`).
 *
 * They read no world's own value: the world's address, its series and its
 * data folder stay in each file, and `copyRunsOf` is handed the folder its
 * copies are written to. `expect` is the fixtures', as every e2e file's is,
 * and nothing comes through `$lib`, which Playwright resolves none of.
 */

/** The children of [pid] that are ffmpeg, read from /proc by pid alone. */
export function ffmpegsOf(pid: number): number[] {
	if (!existsSync(`/proc/${pid}/task`)) return [];
	const kids: number[] = [];
	for (const t of execFileSync('ls', [`/proc/${pid}/task`])
		.toString()
		.split('\n')
		.filter(Boolean)) {
		try {
			kids.push(
				...readFileSync(`/proc/${pid}/task/${t}/children`, 'utf8')
					.split(' ')
					.filter(Boolean)
					.map(Number)
			);
		} catch {
			// A thread gone since.
		}
	}
	return kids.filter((k) => {
		try {
			return readFileSync(`/proc/${k}/comm`, 'utf8').trim() === 'ffmpeg';
		} catch {
			return false;
		}
	});
}

export function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (e) {
		return (e as NodeJS.ErrnoException).code !== 'ESRCH';
	}
}

/**
 * The ffmpeg children of [pid] writing a copy (into [repack], the data
 * folder's `repack/`), by pid and their own command line: the preview's other
 * ffmpegs (a seek preview, an episode picture, a fingerprint) are not an
 * encode a player asked for.
 */
export const copyRunsOf = (pid: number, repack: string) =>
	ffmpegsOf(pid)
		.filter((k) => {
			try {
				return readFileSync(`/proc/${k}/cmdline`, 'utf8').includes(repack);
			} catch {
				return false;
			}
		})
		.sort();

export const player = (page: Page) => page.locator('.player');

/** What the element plays: the file's address, or a blob of hls.js's, and where. */
export const state = (page: Page) =>
	page.evaluate(() => {
		const v = document.querySelector<HTMLVideoElement>('.player video')!;
		return { src: v.currentSrc, at: v.currentTime, ready: v.readyState, paused: v.paused };
	});

/** The loudest pitch the element sends out, in Hz, over half a second of play. */
export const heard = (page: Page) =>
	page.evaluate(async () => {
		const v = document.querySelector<HTMLVideoElement>('.player video')!;
		const w = window as unknown as { an?: AnalyserNode; ac?: AudioContext };
		if (!w.an) {
			w.ac = new AudioContext();
			w.an = w.ac.createAnalyser();
			w.an.fftSize = 8192;
			w.ac.createMediaElementSource(v).connect(w.an);
			w.an.connect(w.ac.destination);
		}
		await w.ac!.resume();
		v.muted = false;
		v.volume = 1;
		await new Promise((ok) => setTimeout(ok, 600));
		const bins = new Float32Array(w.an.frequencyBinCount);
		w.an.getFloatFrequencyData(bins);
		let best = 0;
		for (let i = 1; i < bins.length; i++) if (bins[i] > bins[best]) best = i;
		if (best === 0)
			throw new Error(
				`nothing heard: context ${w.ac!.state}, paused ${v.paused}, muted ${v.muted}, at ${v.currentTime}`
			);
		return Math.round((best * w.ac!.sampleRate) / w.an.fftSize);
	});
/** 440 Hz is JA, 660 Hz EN, give or take a bin. */
export const tone = (hz: number) =>
	Math.abs(hz - 440) < 15 ? 'JA' : Math.abs(hz - 660) < 15 ? 'EN' : `${hz} Hz`;

export async function playingFrom(page: Page) {
	await expect(player(page).locator('.cells .grow')).toContainText('240P', { timeout: 30_000 });
	await expect
		.poll(async () => (await state(page)).ready, { timeout: 30_000 })
		.toBeGreaterThanOrEqual(3);
}

/**
 * PLAY pressed, as a viewer does: headless Chromium refuses a start with
 * sound before the page has had a press, and after one it lets every later
 * attach of this page start by itself. Firefox, as Playwright launches it,
 * refuses neither (measured: `play()` with sound resolved, and a new
 * `AudioContext` resumed, on a page no one had pressed), so there the press
 * is only the viewer's.
 */
export async function press(page: Page) {
	if (!(await state(page)).paused) return;
	await page.mouse.move(120, 120);
	await page.mouse.move(640, 300 + Math.random() * 10);
	await player(page).locator('.cluster').getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(async () => (await state(page)).paused).toBe(false);
}

/**
 * Where the picture lands once the next source plays, caught by the
 * element's own event. A pick that attaches nothing says so in 20 s, not as
 * the test's timeout.
 */
export const landing = (page: Page) =>
	page.evaluate(() => {
		const v = document.querySelector<HTMLVideoElement>('.player video')!;
		const w = window as unknown as { landed?: Promise<number> };
		w.landed = new Promise<number>((ok, no) => {
			const late = setTimeout(
				() => no(new Error('no new source played within 20 s of the pick')),
				20_000
			);
			const played = () => {
				clearTimeout(late);
				ok(v.currentTime);
			};
			v.addEventListener('emptied', () => v.addEventListener('playing', played, { once: true }), {
				once: true
			});
		});
	});
export const landed = (page: Page) =>
	page.evaluate(() => (window as unknown as { landed: Promise<number> }).landed);

export async function pick(page: Page, name: string) {
	await page.mouse.move(120, 120);
	await page.mouse.move(640, 300 + Math.random() * 10);
	await player(page).locator('.cells .grow').click();
	const sheet = page.getByRole('dialog', { name: 'Playback settings' });
	await expect(sheet).toBeVisible();
	const audio = sheet.getByRole('group', { name: 'Audio' }).getByRole('button');
	await expect(audio).toHaveText(['JA', 'EN']);
	await sheet
		.getByRole('group', { name: 'Audio' })
		.getByRole('button', { name, exact: true })
		.click();
	await expect(
		sheet.getByRole('group', { name: 'Audio' }).getByRole('button', { name, exact: true })
	).toHaveClass(/on/);
	await sheet.getByRole('button', { name: 'Close' }).click();
	await expect(sheet).toBeHidden();
}

/**
 * The copies' playlists asked for of [id] (GETs: a let-go is a DELETE),
 * each as its track and sound, the height its picture is converted at
 * where it is (a picture this browser takes is never converted), and the
 * subtitle track drawn into it where one is.
 */
export const listsAsked = (asked: URL[], id: number) =>
	asked
		.filter((u) => /\/audio\/\d+$/.test(u.pathname) && u.pathname.includes(`/file/${id}/`))
		.map(
			(u) =>
				`${u.pathname.split('/').at(-1)} ${u.searchParams.get('sound') ?? 'copy'}` +
				(u.searchParams.has('picture') ? ` p${u.searchParams.get('picture')}` : '') +
				(u.searchParams.has('burn') ? ` b${u.searchParams.get('burn')}` : '')
		);

/** Paused, then moved to [t]: where the element says it landed once seeked. */
export const seekTo = (page: Page, t: number) =>
	page.evaluate(async (t) => {
		const v = document.querySelector<HTMLVideoElement>('.player video')!;
		v.pause();
		v.currentTime = t;
		await new Promise((ok) => v.addEventListener('seeked', ok, { once: true }));
		return v.currentTime;
	}, t);
