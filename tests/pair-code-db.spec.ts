import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * What the WI-FI code's link does (`/pair/<code>`, doc/WIFI.md): a phone's
 * request redeems it and pairs, and the same link opened on the computer
 * itself, which the Wi-Fi listener marks `x-tsundoku-self: 1`, does neither.
 * The marking, and that no client can forge it, is tests/lan-listen.spec.ts's.
 */

process.env.DATABASE_PATH = ':memory:';
vi.mock('$env/dynamic/private', () => ({ env: process.env }));
vi.mock('$app/environment', () => ({ dev: false, browser: false, building: false }));

const { pairedCount, pairing } = await import('$lib/server/pairing');
const { getDb } = await import('$lib/server/db');
const { GET } = await import('../src/routes/pair/[code]/+server');

const HOME = new URL('http://192.168.77.23:42143');

/** The link opened, as the hook hands it over: where it goes, and the cookies it set. */
async function open(code: string, headers: Record<string, string> = {}, locals = {}) {
	const set: string[] = [];
	const url = new URL(`/pair/${code}`, HOME);
	const event = {
		params: { code },
		url,
		request: new Request(url, { headers }),
		cookies: { set: (name: string) => void set.push(name) },
		locals: { via: 'lan', paired: false, ...locals }
	} as unknown as Parameters<typeof GET>[0];
	try {
		await GET(event);
	} catch (e) {
		return { to: (e as { location: string }).location, set: set.length };
	}
	throw new Error('the link went nowhere');
}

afterEach(() => void getDb().prepare(`DELETE FROM paired_devices`).run());

describe('the WI-FI code’s link', () => {
	it('opened on the computer itself pairs nothing and leaves the code for the phone', async () => {
		const { code } = pairing.fresh(Date.now());
		expect(await open(code, { 'x-tsundoku-self': '1' })).toEqual({ to: '/', set: 0 });
		expect(pairedCount()).toBe(0);
		// The phone, next: the same code is still good, once.
		expect(await open(code)).toEqual({ to: '/welcome', set: 1 });
		expect(pairedCount()).toBe(1);
		expect(await open(code)).toEqual({ to: '/login?pair=used', set: 0 });
	});

	it('off the Wi-Fi listener, or from a phone that is in, redeems nothing either', async () => {
		const { code } = pairing.fresh(Date.now());
		expect(await open(code, {}, { via: 'local' })).toEqual({ to: '/', set: 0 });
		expect(await open(code, {}, { paired: true })).toEqual({ to: '/', set: 0 });
		expect(pairedCount()).toBe(0);
		expect((await open(code)).to).toBe('/welcome');
	});
});
