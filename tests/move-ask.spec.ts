import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Cookies } from '@sveltejs/kit';
import { forgetSearches, keptSearch } from '../src/lib/server/search-kept';

/**
 * Who MOVE's asks are fresh for (doc/MOVE.md, "Asked once, asked again"):
 * the listing shares the answers kept for its words, TRY AGAIN (the `ask`
 * route) asks the source again. The source is a fake behind the real
 * `keptSearch`, so what is kept and what is asked are the app's own rules;
 * the series, its sources and reveal are stubs, as the route only needs them
 * to say yes.
 */

const answers: (string | Error)[] = [];
let calls = 0;

vi.mock('$lib/server/downloads', () => ({
	isDownloadsError: () => false,
	searchSource: (sourceId: string, q: string, _reveal: boolean, fresh = false) =>
		keptSearch(sourceId, q, fresh, async () => {
			calls++;
			const next = answers.shift() ?? 'nothing queued';
			if (next instanceof Error) throw next;
			return [{ id: `${sourceId}~${next}`, title: next }];
		})
}));
vi.mock('$lib/server/prefs', () => ({ isRevealed: () => false }));
vi.mock('$lib/server/series', () => ({ seriesPage: () => ({ hidden: false, title: 'Moon' }) }));
vi.mock('$lib/server/move', () => ({
	moveState: () => ({ eligible: true, kind: 'manga', formerSourceId: null }),
	moveSources: async () => [{ id: 's1', name: 'Source One' }],
	moveComparison: async () => null,
	MoveError: class extends Error {}
}));

const { askOne } = await import('../src/routes/series/[id]/move/access.server');
const { GET } = await import('../src/routes/series/[id]/move/ask/+server');

/** TRY AGAIN as the page sends it: `./ask?source=…&q=…`. */
async function tryAgain(source: string, q: string) {
	const url = new URL(`http://x/series/1/move/ask?source=${source}&q=${encodeURIComponent(q)}`);
	const event = { params: { id: '1' }, url, cookies: {} as Cookies };
	const res = await GET(event as unknown as Parameters<typeof GET>[0]);
	return res.json();
}

const titles = (s: { ok: boolean; value?: { title: string }[] }) => s.value?.map((h) => h.title);

describe('MOVE: the listing shares kept answers, TRY AGAIN asks again', () => {
	beforeEach(() => {
		forgetSearches();
		answers.length = 0;
		calls = 0;
	});

	it('a second listing of the same words is answered from what was kept', async () => {
		answers.push('first', 'second');
		expect(titles(await askOne('s1', 'moon', false, false))).toEqual(['first']);
		expect(titles(await askOne('s1', 'moon', false, false))).toEqual(['first']);
		expect(calls).toBe(1);
	});

	it('TRY AGAIN asks the source again rather than taking the kept answer, and keeps its own', async () => {
		answers.push('listed', 'asked again');
		await askOne('s1', 'moon', false, false);
		expect(titles(await tryAgain('s1', 'moon'))).toEqual(['asked again']);
		expect(calls).toBe(2);
		// The fresh answer is the one kept for the next listing.
		expect(titles(await askOne('s1', 'moon', false, false))).toEqual(['asked again']);
		expect(calls).toBe(2);
	});

	it('TRY AGAIN does not join a call still under way for the same words', async () => {
		answers.push('slow listing', 'asked again');
		const listing = askOne('s1', 'moon', false, false);
		const again = tryAgain('s1', 'moon');
		expect(titles(await again)).toEqual(['asked again']);
		expect(titles(await listing)).toEqual(['slow listing']);
		expect(calls).toBe(2);
	});

	it('a failure is never kept: it shows as not answered, and the next listing asks again', async () => {
		answers.push(new Error('the site is down'), 'back up');
		expect(await askOne('s1', 'moon', false, false)).toEqual({
			ok: false,
			error: 'the site is down'
		});
		expect(titles(await askOne('s1', 'moon', false, false))).toEqual(['back up']);
		expect(calls).toBe(2);
	});

	it('a TRY AGAIN that fails again is not answered, and leaves nothing kept', async () => {
		answers.push('listed', new Error('still down'), 'third');
		await askOne('s1', 'moon', false, false);
		expect(await tryAgain('s1', 'moon')).toEqual({ ok: false, error: 'still down' });
		// The fresh failure replaced the old answer and is not kept either: the
		// next listing asks, rather than showing the source as answered.
		expect(titles(await askOne('s1', 'moon', false, false))).toEqual(['third']);
		expect(calls).toBe(3);
	});

	it('only a source MOVE asks for this series is asked again', async () => {
		await expect(tryAgain('elsewhere', 'moon')).rejects.toMatchObject({ status: 404 });
		expect(calls).toBe(0);
	});
});
