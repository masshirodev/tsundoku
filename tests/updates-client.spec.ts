import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { overwriteGetLocale } from '$lib/paraglide/runtime';
import {
	DONE_KEY,
	SNOOZE_MS,
	asks,
	clock,
	downloadLine,
	installAndWait,
	laterFor,
	noteLines,
	offerMeta,
	parseLater,
	releasedOn,
	runningBand,
	type UpdateView
} from '../src/lib/updates';

/**
 * The update modal on entry (doc/UPDATES.md, "Told on entry"):
 * when it asks, its words, and the UPDATE loop it shares with SETTINGS. The
 * modal itself can't be reached end to end: it needs a release-dated build
 * and a manifest signed with the release key, which no test holds.
 */

const view = (o: Partial<UpdateView> = {}): UpdateView => ({
	current: '2026.10.30.4',
	checkedAt: 1,
	available: { version: '2026.11.02', date: '2026-11-02', notes: 'One.\nTwo.', size: 182_000_000 },
	platform: 'windows',
	how: 'install',
	download: null,
	error: null,
	install: null,
	...o
});

describe('when the modal asks', () => {
	const now = 1_000_000;
	it('asks about a version until LATER, then not for a day', () => {
		expect(asks('2026.11.02', null, now)).toBe(true);
		const later = laterFor('2026.11.02', now);
		expect(later.until - now).toBe(SNOOZE_MS);
		expect(asks('2026.11.02', later, now + SNOOZE_MS - 1)).toBe(false);
		expect(asks('2026.11.02', later, now + SNOOZE_MS)).toBe(true);
	});
	it('a newer version asks at once, whatever LATER said about the last', () => {
		expect(asks('2026.11.05', laterFor('2026.11.02', now), now)).toBe(true);
	});
	it('reads what it kept, and nothing broken', () => {
		expect(parseLater(JSON.stringify({ version: 'v', until: 5 }))).toEqual({
			version: 'v',
			until: 5
		});
		for (const bad of [null, '', '{', '[]', '{"version":1,"until":2}', '"x"'])
			expect(parseLater(bad)).toBeNull();
	});
});

describe("the modal's words", () => {
	it('says when, how big and signed by what', () => {
		expect(offerMeta(view())).toBe("RELEASED 2 NOV · 182 MB · SIGNED BY TSUNDOKU'S RELEASE KEY");
		expect(
			offerMeta(
				view({
					how: 'download',
					platform: 'linux',
					available: { ...view().available!, size: 164_000_000 }
				})
			)
		).toBe('RELEASED 2 NOV · LINUX · 164 MB · SIGNED');
		expect(offerMeta(view({ available: { ...view().available!, size: null } }))).toBe(
			"RELEASED 2 NOV · SIGNED BY TSUNDOKU'S RELEASE KEY"
		);
		expect(offerMeta(view({ available: null }))).toBe('');
	});
	it('dates and notes', () => {
		expect(releasedOn('2026-01-09')).toBe('9 JAN');
		expect(releasedOn('9999-13-01')).toBe('9999-13-01');
		// The day as written, in every zone: built locally, never as UTC's midnight,
		// which is the day before west of UTC (run under Pacific/Pago_Pago).
		expect(releasedOn('2026-09-01')).toBe('1 SEP');
		expect(releasedOn('2026-12-31')).toBe('31 DEC');
		overwriteGetLocale(() => 'pt-BR');
		try {
			expect(releasedOn('2026-09-01')).toBe('1 SET');
		} finally {
			overwriteGetLocale(() => 'en');
		}
		expect(noteLines('A.\r\n\n  B.  \n')).toEqual(['A.', 'B.']);
	});
	it('counts a download, and the wait', () => {
		expect(downloadLine({ bytes: 76_000_000, total: 182_000_000 })).toBe('76 OF 182 MB · 41%');
		expect(downloadLine({ bytes: 0, total: 182_000_000 })).toBe('0 OF 182 MB · 0%');
		// Done reads whole: the part is the total's own figure.
		expect(downloadLine({ bytes: 1_460_000_000, total: 1_460_000_000 })).toBe(
			'1.5 OF 1.5 GB · 100%'
		);
		// The part in the total's unit and the language's decimals: once "0.8 DE 1,5 GB".
		expect(downloadLine({ bytes: 800_000_000, total: 1_500_000_000 })).toBe('0.8 OF 1.5 GB · 53%');
		overwriteGetLocale(() => 'pt-BR');
		try {
			expect(downloadLine({ bytes: 800_000_000, total: 1_500_000_000 })).toBe(
				'0,8 DE 1,5 GB · 53%'
			);
		} finally {
			overwriteGetLocale(() => 'en');
		}
		expect(clock(24_900)).toBe('0:24');
		expect(clock(125_000)).toBe('2:05');
		expect(clock(-5)).toBe('0:00');
		// Past an hour the wait says its hours, as every other clock does.
		expect(clock(3_725_000)).toBe('1:02:05');
	});
	it("the library's band while a hidden UPDATE runs", () => {
		expect(runningBand(null)).toBeNull();
		expect(runningBand({ phase: 'failed', error: 'x' })).toBeNull();
		expect(runningBand({ phase: 'downloading', bytes: 76_000_000, total: 182_000_000 })).toEqual({
			title: 'UPDATING · 41%',
			detail: '76 OF 182 MB · TSUNDOKU WILL REOPEN BY ITSELF'
		});
		expect(runningBand({ phase: 'installing' })?.title).toBe('UPDATING · INSTALLING');
	});
});

describe('UPDATE, followed until the new version answers', () => {
	const store = new Map<string, string>();
	beforeEach(() => {
		store.clear();
		vi.stubGlobal('localStorage', {
			getItem: (k: string) => store.get(k) ?? null,
			setItem: (k: string, v: string) => void store.set(k, v),
			removeItem: (k: string) => void store.delete(k)
		});
	});
	afterEach(() => vi.unstubAllGlobals());

	const json = (body: unknown, status = 200) =>
		new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

	it('hears the old server, then nobody, then reloads onto the new one', async () => {
		const answers: (() => Response)[] = [
			() => json(view({ install: { phase: 'downloading', bytes: 0, total: 10 } }), 202),
			() => json(view({ install: { phase: 'installing' } })),
			() => {
				throw new TypeError('fetch failed');
			},
			() => json(view({ current: '2026.11.02', available: null }))
		];
		const fetcher = vi.fn(async () => answers.shift()!());
		const seen: string[] = [];
		let away = 0;
		const reload = vi.fn();
		await installAndWait({
			target: '2026.11.02',
			onView: (v) => seen.push(v.install?.phase ?? 'none'),
			onAway: () => away++,
			fetcher: fetcher as unknown as typeof fetch,
			reload,
			every: 0
		});
		expect(seen).toEqual(['downloading', 'installing']);
		expect(away).toBe(1);
		expect(reload).toHaveBeenCalledOnce();
		// The reload's library says UPDATED TO, once.
		expect(store.get(DONE_KEY)).toBe('2026.11.02');
	});

	it('gives up an ask that stalls, counts it as nobody answering, and asks again', async () => {
		// The first ask's server takes the request and never answers: without a
		// limit the loop would wait on it for good, the modal frozen on its last view.
		let stalled = 0;
		const answers: ((signal: AbortSignal) => Promise<Response>)[] = [
			async () => json(view({ install: { phase: 'installing' } }), 202),
			(signal) =>
				new Promise((_, no) => {
					stalled++;
					signal.addEventListener('abort', () => no(new DOMException('aborted', 'AbortError')));
				}),
			async () => json(view({ current: '2026.11.02', available: null }))
		];
		const fetcher = vi.fn((_url: string, init?: RequestInit) => answers.shift()!(init!.signal!));
		let away = 0;
		const reload = vi.fn();
		await installAndWait({
			target: '2026.11.02',
			onView: () => {},
			onAway: () => away++,
			fetcher: fetcher as unknown as typeof fetch,
			reload,
			every: 0,
			askMs: 20
		});
		expect(stalled).toBe(1);
		expect(away).toBe(1);
		expect(reload).toHaveBeenCalledOnce();
		expect(fetcher).toHaveBeenCalledTimes(3);
	});

	it('stops at a failure, and a refusal says why', async () => {
		const failed = vi.fn(async () =>
			json(view({ install: { phase: 'failed', error: 'downloaded 3 bytes, expected 10' } }))
		);
		const views: UpdateView[] = [];
		await installAndWait({
			target: '2026.11.02',
			onView: (v) => views.push(v),
			fetcher: failed as unknown as typeof fetch,
			every: 0
		});
		expect(views.at(-1)?.install).toEqual({
			phase: 'failed',
			error: 'downloaded 3 bytes, expected 10'
		});

		const refused = vi.fn(async () => json({ message: 'this copy updates by download' }, 409));
		let why = '';
		await installAndWait({
			target: '2026.11.02',
			onView: () => {},
			onRefused: (w) => (why = w),
			fetcher: refused as unknown as typeof fetch
		});
		expect(why).toBe('this copy updates by download');
		expect(refused).toHaveBeenCalledOnce();
	});
});
