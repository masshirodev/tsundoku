import { describe, expect, it } from 'vitest';
import {
	inLine,
	isInLine,
	RETRY_AFTER_CAP_S,
	retryAfter,
	stillHolds,
	stopsThePass
} from '../src/lib/server/outbound';

/** A promise and the hand that settles it, for holding a run open. */
function gate<T = void>() {
	let open!: (v: T) => void;
	let fail!: (e: unknown) => void;
	const p = new Promise<T>((res, rej) => {
		open = res;
		fail = rej;
	});
	return { p, open, fail };
}

/** Let every queued promise callback run (a few macrotask turns). */
const settle = async (turns = 5) => {
	for (let i = 0; i < turns; i++) await new Promise((r) => setTimeout(r, 0));
};

// The rule's own cases are tests/in-line.spec.ts'; Tracking and mining take
// their `inLine` from here, so this one holds that outbound.ts hands them a line.
describe('inLine', () => {
	it('outbound.ts’ own line: a run waits for the one before it under its key, and isInLine says so until the last settles', async () => {
		const order: string[] = [];
		const first = gate();
		const a = inLine('t:senders', async () => {
			order.push('a starts');
			await first.p;
			order.push('a ends');
			return 'a';
		});
		const b = inLine('t:senders', async () => {
			order.push('b starts');
			return 'b';
		});
		expect(isInLine('t:senders')).toBe(true);
		await settle();
		expect(order).toEqual(['a starts']);
		first.open();
		expect(await a).toBe('a');
		expect(await b).toBe('b');
		expect(order).toEqual(['a starts', 'a ends', 'b starts']);
		await settle();
		expect(isInLine('t:senders')).toBe(false);
	});
});

describe('stillHolds', () => {
	it('compares every column with IS, in the order given, NULL included', () => {
		const row = { wanted_at: 5, progress: null, status: 'reading', score: undefined };
		expect(stillHolds(row, ['wanted_at', 'progress', 'status', 'score'])).toEqual({
			sql: 'wanted_at IS ? AND progress IS ? AND status IS ? AND score IS ?',
			args: [5, null, 'reading', null]
		});
	});
});

describe('stopsThePass', () => {
	it('stops for no answer, a server error, the token and the rate; anything else is the row’s', () => {
		const stops = [undefined, 500, 502, 503, 599, 401, 403, 429];
		const goesOn = [400, 404, 409, 410, 413, 422];
		for (const s of stops) expect(stopsThePass(s), String(s)).toBe(true);
		for (const s of goesOn) expect(stopsThePass(s), String(s)).toBe(false);
	});
});

describe('retryAfter', () => {
	const NOW = Date.UTC(2026, 9, 21, 7, 28, 0);

	it('reads seconds', () => {
		expect(retryAfter('12', 10, NOW)).toEqual({ ms: 12_000, wait: true });
		expect(retryAfter(' 0 ', 10, NOW)).toEqual({ ms: 0, wait: true });
	});

	it('reads an HTTP-date in the future as the time until it', () => {
		// All three of RFC 9110's forms: IMF-fixdate, RFC 850, asctime (UTC).
		for (const date of [
			'Wed, 21 Oct 2026 07:28:30 GMT',
			'Wednesday, 21-Oct-26 07:28:30 GMT',
			'Wed Oct 21 07:28:30 2026'
		])
			expect(retryAfter(date, 10, NOW), date).toEqual({ ms: 30_000, wait: true });
		expect(retryAfter('Wed Oct  1 07:28:30 2026', 10, Date.UTC(2026, 9, 1, 7, 28))).toEqual({
			ms: 30_000,
			wait: true
		});
	});

	it('reads an HTTP-date already past as no wait', () => {
		expect(retryAfter('Wed, 21 Oct 2026 07:27:00 GMT', 10, NOW)).toEqual({ ms: 0, wait: true });
	});

	it('takes the caller’s default for a missing or unreadable header', () => {
		expect(retryAfter(null, 10, NOW)).toEqual({ ms: 10_000, wait: true });
		expect(retryAfter(undefined, 60, NOW)).toEqual({ ms: 60_000, wait: true });
		expect(retryAfter('', 10, NOW)).toEqual({ ms: 10_000, wait: true });
		expect(retryAfter('soon', 10, NOW)).toEqual({ ms: 10_000, wait: true });
		expect(retryAfter('-5', 10, NOW)).toEqual({ ms: 10_000, wait: true });
		expect(retryAfter('1.5', 10, NOW)).toEqual({ ms: 10_000, wait: true });
		// Date.parse would take each of these as a date (in 2027, 2001, …).
		for (const garbage of ['x 2027', 'foo 1', 'Mon 2', '1 hour'])
			expect(retryAfter(garbage, 60, NOW), garbage).toEqual({ ms: 60_000, wait: true });
	});

	it('takes the caller’s default for a date that does not exist, in all three forms', () => {
		// Date.parse rolls each of these to another moment (31 Feb is 3 March,
		// 24:00:00 the next midnight), or misreads it (second 60), rather than
		// answering NaN.
		for (const date of [
			'Sun, 31 Feb 2027 00:00:00 GMT',
			'Sunday, 31-Feb-27 00:00:00 GMT',
			'Sun Feb 31 00:00:00 2027',
			'Mon, 29 Feb 2027 00:00:00 GMT',
			'Monday, 29-Feb-27 00:00:00 GMT',
			'Mon Feb 29 00:00:00 2027',
			'Fri, 31 Apr 2027 00:00:00 GMT',
			'Friday, 31-Apr-27 00:00:00 GMT',
			'Fri Apr 31 00:00:00 2027',
			'Wed, 21 Oct 2026 24:00:00 GMT',
			'Wednesday, 21-Oct-26 24:00:00 GMT',
			'Wed Oct 21 24:00:00 2026',
			'Wed, 21 Oct 2026 07:28:60 GMT',
			'Wednesday, 21-Oct-26 07:28:60 GMT',
			'Wed Oct 21 07:28:60 2026'
		])
			expect(retryAfter(date, 60, NOW), date).toEqual({ ms: 60_000, wait: true });
	});

	it('still reads a leap day that exists, in all three forms', () => {
		const before = Date.UTC(2028, 1, 28, 23, 59, 30);
		for (const date of [
			'Tue, 29 Feb 2028 00:00:00 GMT',
			'Tuesday, 29-Feb-28 00:00:00 GMT',
			'Tue Feb 29 00:00:00 2028'
		])
			expect(retryAfter(date, 60, before), date).toEqual({ ms: 30_000, wait: true });
	});

	it('says do not wait past the cap, in either form; the cap itself still waits', () => {
		expect(RETRY_AFTER_CAP_S).toBe(60);
		expect(retryAfter('60', 10, NOW)).toEqual({ ms: 60_000, wait: true });
		expect(retryAfter('61', 10, NOW)).toEqual({ ms: 61_000, wait: false });
		expect(retryAfter('3600', 10, NOW)).toEqual({ ms: 3_600_000, wait: false });
		expect(retryAfter('Wed, 21 Oct 2026 08:28:00 GMT', 10, NOW)).toEqual({
			ms: 3_600_000,
			wait: false
		});
		// A default past the cap is past it too.
		expect(retryAfter(null, 120, NOW)).toEqual({ ms: 120_000, wait: false });
	});
});
