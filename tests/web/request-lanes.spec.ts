import { describe, expect, it } from 'vitest';
import {
	BUSY_PICTURE_SLOTS,
	PICTURE_SLOTS,
	laneOf,
	requestLanes
} from '../../web/request-lanes.js';

const tick = async () => {
	for (let i = 0; i < 5; i++) await Promise.resolve();
};

/** Asks for `n` pictures' turns and records which have started, in order. */
function pictures(lanes: ReturnType<typeof requestLanes>, n: number, started: number[]) {
	return Array.from({ length: n }, (_, i) =>
		lanes.admit('picture').then((turn) => {
			started.push(i);
			return turn;
		})
	);
}

describe('which lane a request goes in', () => {
	it('puts an <img>’s request in the picture lane, whatever its path', () => {
		expect(laneOf({ url: 'https://t.test/api/anything', destination: 'image' })).toBe('picture');
	});

	it('keeps a page’s data, an action and a fetch() in the page lane', () => {
		expect(laneOf({ url: 'https://t.test/browse/__data.json' })).toBe('page');
		expect(laneOf({ url: 'https://t.test/browse?/install', method: 'POST' })).toBe('page');
		expect(laneOf({ url: 'https://t.test/api/series/1', destination: '' })).toBe('page');
	});

	it('keeps a posted picture route in the page lane: a write is never held back', () => {
		expect(
			laneOf({ url: 'https://t.test/api/series/1/cover', method: 'POST', destination: 'image' })
		).toBe('page');
	});

	it('trusts a destination that is not an image over the path (a video’s slice)', () => {
		expect(laneOf({ url: 'https://t.test/api/browse/icon/a.b', destination: 'video' })).toBe(
			'page'
		);
	});

	it('knows the picture routes by path when no destination came (an older service worker)', () => {
		for (const path of [
			'/api/browse/icon/eu.kanade.tachiyomi.extension.all.example',
			'/api/browse/novel-cover/tok',
			'/api/downloads/engine-image/tok',
			'/api/series/12/cover',
			'/api/entries/34/cover',
			'/api/entries/34/pages/2/thumb',
			'/api/anime/thumb/5',
			'/series/volume-cover/7',
			'/series/season-cover/12/2'
		])
			expect(laneOf({ url: `https://t.test${path}?v=1` }), path).toBe('picture');
		expect(laneOf({ url: 'https://t.test/api/entries/34/pages/2' })).toBe('page');
		expect(laneOf({ url: 'not a url at all \u0000' })).toBe('page');
	});
});

describe('the server worker’s lanes', () => {
	it('starts a page at once, however many pictures wait', async () => {
		const lanes = requestLanes();
		const started: number[] = [];
		pictures(lanes, 20, started);
		const page = await lanes.admit('page');
		expect(page.waited).toBe(0);
		expect(lanes.state).toMatchObject({ pages: 1, pictures: PICTURE_SLOTS });
	});

	it('runs at most four pictures at once, first come first served', async () => {
		const lanes = requestLanes();
		const started: number[] = [];
		const turns = pictures(lanes, 10, started);
		await tick();
		expect(started).toEqual([0, 1, 2, 3]);
		expect(lanes.state).toMatchObject({ pictures: 4, waiting: 6 });
		(await turns[1]).done();
		await tick();
		expect(started).toEqual([0, 1, 2, 3, 4]);
	});

	it('lets only one picture start while a page waits for its answer, then four again', async () => {
		const lanes = requestLanes();
		const started: number[] = [];
		const turns = pictures(lanes, 10, started);
		await tick();
		const page = await lanes.admit('page');
		expect(lanes.state.limit).toBe(BUSY_PICTURE_SLOTS);
		// The four already running finish; only one more starts beside the page.
		for (const t of turns.slice(0, 4)) (await t).done();
		await tick();
		expect(started).toEqual([0, 1, 2, 3, 4]);
		expect(lanes.state).toMatchObject({ pages: 1, pictures: 1, waiting: 5 });
		// The page answered: the lane opens up to four.
		page.done();
		await tick();
		expect(started).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
	});

	it('never stops pictures, however many pages keep coming', async () => {
		const lanes = requestLanes();
		const started: number[] = [];
		const turns = pictures(lanes, 6, started);
		await tick();
		// A page that never answers: pictures still move, one at a time.
		await lanes.admit('page');
		for (const t of turns.slice(0, 4)) (await t).done();
		await tick();
		for (let next = 4; next < 6; next++) {
			expect(started.at(-1)).toBe(next);
			(await turns[next]).done();
			await tick();
		}
		expect(started).toEqual([0, 1, 2, 3, 4, 5]);
	});

	it('counts a done called twice once', async () => {
		const lanes = requestLanes({ slots: 1 });
		const started: number[] = [];
		const turns = pictures(lanes, 3, started);
		await tick();
		const first = await turns[0];
		first.done();
		first.done();
		await tick();
		// A second done must not have freed a slot it never held.
		expect(started).toEqual([0, 1]);
		expect(lanes.state.pictures).toBe(1);
		const page = await lanes.admit('page');
		page.done();
		page.done();
		expect(lanes.state.pages).toBe(0);
	});

	it('says how long a picture waited', async () => {
		let clock = 0;
		const lanes = requestLanes({ slots: 1, now: () => clock });
		const first = await lanes.admit('picture');
		const second = lanes.admit('picture');
		clock = 250;
		first.done();
		expect((await second).waited).toBe(250);
		expect(first.waited).toBe(0);
	});

	it('keeps at least one slot, whatever it is given', async () => {
		const lanes = requestLanes({ slots: 0, busySlots: 0 });
		const started: number[] = [];
		pictures(lanes, 2, started);
		await lanes.admit('page');
		await tick();
		expect(started).toEqual([0]);
	});
});
