import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appBridgeStub } from './app-bridge-stub';
import {
	LIMITS,
	parseKeepList,
	parseKeepState,
	queueBand,
	reasonWords,
	roomLeft,
	selectLine,
	sizeOf,
	thatFit,
	unitCount,
	type KeepMeter,
	type KeepPlan,
	type KeepQueue,
	type KeepSeries,
	type PlanItem
} from '$lib/app/keep';
import { entryKeep, nextItems, phoneRow } from '$lib/app/keep-row';

/**
 * KEEP ON PHONE's page half (doc/OFFLINE.md, "Kept on the phone"): reading
 * what the app answers, the sums the screens draw from it, and the words of
 * the series' PHONE row. The app's own half is KeepQueueTest.kt's.
 */

const GB = 1_000_000_000;
const MB = 1_000_000;

const queue = (q: Partial<KeepQueue> = {}): KeepQueue => ({
	items: 0,
	done: 0,
	bytes: 0,
	doneBytes: 0,
	series: 0,
	paused: false,
	waiting: null,
	failed: 0,
	network: 'wifi',
	...q
});
const meter = (o: Partial<KeepMeter> = {}): KeepMeter => ({
	limit: 16 * GB,
	reserve: 2 * GB,
	kept: 0,
	free: 41 * GB,
	data: 'no',
	queue: queue(),
	...o
});
const item = (id: number, bytes: number, read = false): PlanItem => ({
	id,
	entries: [id],
	label: `Chapter ${id}`,
	bytes,
	read
});
const kept = (o: Partial<KeepSeries> = {}): KeepSeries => ({
	whole: false,
	paused: false,
	kept: 0,
	bytes: 0,
	queued: 0,
	done: 0,
	qBytes: 0,
	qDone: 0,
	failed: 0,
	read: 0,
	items: {},
	...o
});

describe('parseKeepState', () => {
	it('reads the meter, the queue and each series, items by id', () => {
		const s = parseKeepState(
			JSON.stringify({
				limit: 16 * GB,
				reserve: 2 * GB,
				kept: 530 * MB,
				free: 41 * GB,
				data: 'chapters',
				queue: { items: 10, done: 4, waiting: 'wifi', network: 'data' },
				series: {
					'12': {
						kept: 4,
						bytes: 200 * MB,
						items: {
							'40': { s: 'kept' },
							'41': { s: 'copying', p: 1.7 },
							'42': { s: 'failed', r: 'gone' },
							'43': { s: 'nonsense' }
						}
					}
				}
			})
		)!;
		expect(s.limit).toBe(16 * GB);
		expect(s.data).toBe('chapters');
		expect(s.queue).toMatchObject({ items: 10, done: 4, waiting: 'wifi', network: 'data' });
		expect(s.series['12'].kept).toBe(4);
		expect(s.series['12'].items).toEqual({
			'40': { s: 'kept' },
			'41': { s: 'copying', p: 1 },
			'42': { s: 'failed', r: 'gone' }
		});
	});

	it('is null for no answer, a refusal or junk, and takes unknown values as their defaults', () => {
		expect(parseKeepState(null)).toBeNull();
		expect(parseKeepState('')).toBeNull();
		expect(parseKeepState('not json')).toBeNull();
		expect(parseKeepState('[1]')).toBeNull();
		const s = parseKeepState(JSON.stringify({ data: 'lots', queue: { waiting: 'moon' } }))!;
		expect(s.data).toBe('no');
		expect(s.free).toBe(-1);
		expect(s.queue.waiting).toBeNull();
		expect(s.queue.network).toBe('none');
	});
});

describe('parseKeepList', () => {
	it('lists every computer’s series, largest first, and drops a row with no origin or id', () => {
		const l = parseKeepList(
			JSON.stringify({
				limit: 0,
				kept: 3 * GB,
				series: [
					{ origin: 'http://a:1', id: 1, title: 'Small', kind: 'manga', kept: 2, bytes: 10 * MB },
					{
						origin: 'http://b:1',
						id: 2,
						title: 'Large',
						kind: 'anime',
						unit: 'episode',
						bytes: GB
					},
					{ origin: '', id: 3, title: 'No origin' },
					{ origin: 'http://a:1', id: 0, title: 'No id' }
				]
			})
		)!;
		expect(l.series.map((r) => r.title)).toEqual(['Large', 'Small']);
		expect(l.series[0].unit).toBe('episode');
		expect(l.series[1].unit).toBe('chapter');
		expect(l.limit).toBe(0);
		expect(parseKeepList(null)).toBeNull();
	});
});

describe('the sums', () => {
	it('LIMITS are decimal gigabytes, as every size on the screens is, with NONE last', () => {
		expect(LIMITS).toEqual([4 * GB, 8 * GB, 16 * GB, 32 * GB, 0]);
	});

	it('sizeOf adds the items, and says nothing where one is unknown', () => {
		expect(sizeOf([item(1, 20 * MB), item(2, 30 * MB)])).toBe('50.0 MB');
		expect(sizeOf([item(1, 20 * MB), item(2, -1)])).toBe('');
		expect(sizeOf([])).toBe('');
	});

	it('roomLeft is the lesser of the limit’s room and the free space past the reserve', () => {
		expect(roomLeft(meter({ kept: 6 * GB }))).toBe(10 * GB);
		expect(roomLeft(meter({ kept: 6 * GB, free: 5 * GB }))).toBe(3 * GB);
		expect(roomLeft(meter({ kept: 20 * GB }))).toBe(0);
		expect(roomLeft(meter({ limit: 0, free: -1 }))).toBe(-1);
		expect(roomLeft(meter({ limit: 0, free: 1 * GB }))).toBe(0);
	});

	it('thatFit takes items in order until one would not fit', () => {
		const items = [item(1, 4 * MB), item(2, 4 * MB), item(3, 1 * MB)];
		expect(thatFit(items, 9 * MB).map((i) => i.id)).toEqual([1, 2, 3]);
		expect(thatFit(items, 8 * MB).map((i) => i.id)).toEqual([1, 2]);
		expect(thatFit(items, 7 * MB).map((i) => i.id)).toEqual([1]);
		expect(thatFit(items, -1)).toBe(items);
	});

	it('selectLine says what KEEP adds and what is left, or that it is over', () => {
		const m = meter({ kept: 6 * GB });
		expect(selectLine([item(1, 66 * MB)], m)).toBe('KEEP ADDS 66.0 MB · 9.9 GB LEFT UNDER 16.0 GB');
		expect(selectLine([item(1, 11 * GB)], m)).toBe(
			'KEEP ADDS 11.0 GB · OVER THE LIMIT, THE REST WAITS FOR ROOM'
		);
		expect(selectLine([item(1, 66 * MB)], meter({ limit: 0, free: -1 }))).toMatch(/66\.0 MB/);
		expect(selectLine([], m)).toBe('');
	});

	it('unitCount names the unit', () => {
		expect(unitCount(24, 'chapter')).toBe('24 CH.');
		expect(unitCount(2, 'episode')).toBe('2 EP.');
		expect(unitCount(1, 'book')).toBe('1 BOOK');
		expect(unitCount(3, 'book')).toBe('3 BOOKS');
	});

	it('reasonWords says why, and the full phone in the device’s word', () => {
		expect(reasonWords('gone', false)).toBe('GONE FROM THE COMPUTER');
		expect(reasonWords('full', true)).toMatch(/TABLET/);
		expect(reasonWords(undefined, false)).toBe('IT DIDN’T COPY');
	});
});

describe('queueBand', () => {
	it('says nothing with the queue empty', () => {
		expect(queueBand(meter())).toBeNull();
	});

	it('copying: the series, the count, the bytes and the network, with a bar', () => {
		const b = queueBand(
			meter({ queue: queue({ items: 40, done: 14, series: 3, bytes: 2 * GB, doneBytes: GB }) })
		)!;
		expect(b.title).toBe('↓ KEEPING 3 SERIES · 14 OF 40');
		expect(b.detail).toMatch(/1\.0 GB OF 2\.0 GB/);
		expect(b.bar).toBeCloseTo(14 / 40);
		expect(b.wait).toBeNull();
	});

	it('each wait has its words, and failures alone have theirs', () => {
		const left = { items: 10, done: 4 };
		expect(queueBand(meter({ queue: queue({ ...left, waiting: 'limit' }) }))!.title).toBe(
			'16.0 GB REACHED · 6 WAIT'
		);
		expect(queueBand(meter({ queue: queue({ ...left, waiting: 'wifi' }) }))!.wait).toBe('wifi');
		expect(queueBand(meter({ queue: queue({ ...left, waiting: 'full' }) }))!.wait).toBe('full');
		expect(queueBand(meter({ queue: queue({ ...left, waiting: 'paused' }) }))!.wait).toBe('paused');
		expect(queueBand(meter({ queue: queue({ ...left, waiting: 'offline' }) }))!.wait).toBe(
			'offline'
		);
		expect(queueBand(meter({ queue: queue({ items: 3, done: 3, failed: 2 }) }))!.title).toBe(
			'2 DIDN’T COPY'
		);
	});
});

describe('the PHONE row', () => {
	const plan: KeepPlan = {
		id: 12,
		unit: 'chapter',
		items: Array.from({ length: 14 }, (_, i) => item(i + 1, 20 * MB, i < 2))
	};

	it('NEXT 10 is the ten after your place not yet kept; NEXT 2 for episodes', () => {
		expect(nextItems(plan, undefined).map((i) => i.id)).toEqual([3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
		expect(nextItems(plan, { '3': { s: 'kept' } }).map((i) => i.id)[0]).toBe(4);
		expect(nextItems({ ...plan, unit: 'episode' }, undefined)).toHaveLength(2);
		expect(
			nextItems({ ...plan, items: plan.items.map((i) => ({ ...i, read: true })) }, {})
		).toEqual([]);
	});

	it('nothing kept: NEXT, ALL and SELECT, each with its size', () => {
		const r = phoneRow({ plan, kept: undefined, tablet: false, data: 'no', hidden: false })!;
		expect(r.label).toBe('PHONE');
		expect(r.cells.map((c) => [c.act, c.label, c.n])).toEqual([
			['next', 'NEXT 10', '200 MB'],
			['all', 'ALL 14', '280 MB'],
			['select', 'SELECT', '']
		]);
		expect(
			phoneRow({ plan, kept: undefined, tablet: true, data: 'no', hidden: false })!.label
		).toBe('TABLET');
	});

	it('a hidden series has no row, and nor does a plan with nothing in it', () => {
		expect(phoneRow({ plan, kept: undefined, tablet: false, data: 'no', hidden: true })).toBeNull();
		expect(
			phoneRow({
				plan: { ...plan, items: [] },
				kept: undefined,
				tablet: false,
				data: 'no',
				hidden: false
			})
		).toBeNull();
	});

	it('copying: the progress and a bar, with PAUSE or RESUME and STOP', () => {
		const r = phoneRow({
			plan,
			kept: kept({ queued: 10, done: 4, qBytes: 200 * MB, qDone: 80 * MB }),
			tablet: false,
			data: 'no',
			hidden: false
		})!;
		expect(r.bar).toBeCloseTo(0.4);
		expect(r.cells.map((c) => c.act)).toEqual(['pause', 'stop']);
		const paused = phoneRow({
			plan,
			kept: kept({ queued: 10, done: 4, paused: true }),
			tablet: false,
			data: 'no',
			hidden: false
		})!;
		expect(paused.cells[0].act).toBe('resume');
	});

	it('kept: REMOVE READ (dim with none read) and REMOVE ALL', () => {
		const r = phoneRow({
			plan,
			kept: kept({ kept: 10, bytes: 220 * MB, queued: 10, done: 10 }),
			tablet: false,
			data: 'no',
			hidden: false
		})!;
		expect(r.cells.map((c) => [c.act, c.n, c.dim])).toEqual([
			['remove-read', '0', true],
			['remove-all', '10', false]
		]);
	});

	it('some failed: TRY AGAIN n', () => {
		const r = phoneRow({
			plan,
			kept: kept({ kept: 8, failed: 2, queued: 10, done: 10 }),
			tablet: false,
			data: 'no',
			hidden: false
		})!;
		expect(r.cells[0]).toMatchObject({ act: 'retry', n: '2' });
	});

	it('a book is kept whole: KEEP THE BOOK, then REMOVE THE BOOK', () => {
		const book: KeepPlan = {
			id: 7,
			unit: 'book',
			items: [{ ...item(70, 3 * MB), entries: [70, 71] }]
		};
		const before = phoneRow({
			plan: book,
			kept: undefined,
			tablet: false,
			data: 'no',
			hidden: false
		})!;
		expect(before.cells.map((c) => [c.act, c.n])).toEqual([['book', '3.0 MB']]);
		const after = phoneRow({
			plan: book,
			kept: kept({ kept: 1, bytes: 3 * MB, queued: 1, done: 1 }),
			tablet: false,
			data: 'no',
			hidden: false
		})!;
		expect(after.cells.map((c) => c.act)).toEqual(['remove-all']);
	});

	it('entryKeep: each state’s cell', () => {
		expect(entryKeep(undefined, false)).toBeNull();
		expect(entryKeep({ s: 'kept' }, false)).toMatchObject({ mark: 'kept', cell: '↓' });
		expect(entryKeep({ s: 'copying', p: 0.42 }, false)).toMatchObject({ mark: 'pct', cell: '42%' });
		expect(entryKeep({ s: 'failed' }, false)).toMatchObject({ mark: 'fail', cell: '✕' });
		expect(entryKeep({ s: 'waiting' }, false)).toMatchObject({ mark: 'wait', cell: '·' });
		expect(entryKeep({ s: 'kept', newer: 0.5 }, false)!.words).toMatch(/50%/);
	});
});

describe('the calls, over the bridge', () => {
	let w: Record<string, unknown>;
	beforeEach(() => {
		vi.useFakeTimers();
		w = {};
		vi.stubGlobal('window', w);
		vi.stubGlobal('location', { origin: 'http://zen:42143' });
	});
	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	async function withBridge(methods: Record<string, unknown>) {
		w.TsundokuTV = methods;
		appBridgeStub({ shape: 'message', late: 0 });
		vi.resetModules();
		return import('../src/lib/app/keep');
	}

	it('asks keepState for this computer, and reads no keeper as null', async () => {
		const asked: unknown[][] = [];
		const k = await withBridge({
			keepState: (...a: unknown[]) => (asked.push(a), JSON.stringify({ limit: 0, series: {} }))
		});
		const p = k.readKeepState();
		await vi.advanceTimersByTimeAsync(100);
		expect((await p)?.limit).toBe(0);
		expect(asked).toEqual([['http://zen:42143']]);
		const none = await withBridge({ keepState: () => '' });
		const q = none.readKeepState();
		await vi.advanceTimersByTimeAsync(100);
		expect(await q).toBeNull();
	});

	it('KEEP sends ids or all, REMOVE ids, read or all, and the sweep says how deep', async () => {
		const asked: unknown[][] = [];
		const log =
			(name: string, answer: string) =>
			(...a: unknown[]) => (asked.push([name, ...a]), answer);
		const k = await withBridge({
			keep: log('keep', '1'),
			unkeep: log('unkeep', '1'),
			keepSweep: log('keepSweep', '2')
		});
		const run = async <T>(p: Promise<T>) => {
			await vi.advanceTimersByTimeAsync(100);
			return p;
		};
		expect(await run(k.keepItems(12, [40, 41]))).toBe(true);
		expect(await run(k.keepItems(12, 'all'))).toBe(true);
		expect(await run(k.unkeepItems(12, 'read'))).toBe(true);
		expect(await run(k.unkeepItems(9, [3], 'http://home:1'))).toBe(true);
		expect(await run(k.unkeepEverything())).toBe(true);
		expect(await run(k.keepSweep('', true))).toBe(2);
		expect(await run(k.keepSweep())).toBe(2);
		expect(asked).toEqual([
			['keep', 'http://zen:42143', '12', '[40,41]'],
			['keep', 'http://zen:42143', '12', 'all'],
			['unkeep', 'http://zen:42143', '12', 'read'],
			['unkeep', 'http://home:1', '9', '[3]'],
			['unkeep', '', '', 'all'],
			['keepSweep', '', 'deep'],
			['keepSweep', 'http://zen:42143', '']
		]);
	});

	it('the sweep with no answer is -1, not a count', async () => {
		const k = await withBridge({ keepSweep: () => '' });
		const p = k.keepSweep();
		await vi.advanceTimersByTimeAsync(100);
		expect(await p).toBe(-1);
	});
});
