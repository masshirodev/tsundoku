import { describe, expect, it, vi } from 'vitest';
import { withoutKeepaliveOrNoStore } from '../../web/keepalive.js';

// web/keepalive.js: Firefox sends a keepalive request past the service worker,
// and refuses a no-store write while offline before the worker is asked, so the
// web edition's page sends its own without either.
describe('the page’s fetch in the web edition', () => {
	const ORIGIN = 'https://tsundoku.lt';
	const seen = () => {
		const calls: [unknown, RequestInit | undefined][] = [];
		const fetch = vi.fn(async (input: unknown, init?: RequestInit) => {
			calls.push([input, init]);
			return new Response(null);
		});
		return {
			calls,
			wrapped: withoutKeepaliveOrNoStore(fetch as unknown as typeof globalThis.fetch, ORIGIN)
		};
	};

	it('drops keepalive from a request to its own address, keeping the rest', async () => {
		const { calls, wrapped } = seen();
		await wrapped('/api/reading', { method: 'POST', body: 'x', keepalive: true });
		await wrapped(`${ORIGIN}/api/devices/sync`, { keepalive: true });
		await wrapped(new Request(`${ORIGIN}/api/x`), { keepalive: true });
		expect(calls.map(([, i]) => i?.keepalive)).toEqual([false, false, false]);
		expect(calls[0][1]).toMatchObject({ method: 'POST', body: 'x' });
	});

	it('leaves another site’s request, and a request without the flag, as they were', async () => {
		const { calls, wrapped } = seen();
		const init = { keepalive: true };
		await wrapped('https://elsewhere.example/beacon', init);
		await wrapped('/api/plain', { method: 'GET' });
		await wrapped('/api/none');
		expect(calls[0][1]).toBe(init);
		expect(calls[1][1]).toEqual({ method: 'GET' });
		expect(calls[2][1]).toBeUndefined();
	});

	it('sends its own no-store write with the default cache mode, a form’s post and a Request’s own included', async () => {
		const { calls, wrapped } = seen();
		const body = new URLSearchParams({ title: 'x' });
		await wrapped('/series/7/edit?/save', { method: 'POST', cache: 'no-store', body });
		await wrapped(`${ORIGIN}/api/updates`, { method: 'patch', cache: 'no-store' });
		const own = new Request(`${ORIGIN}/series/7/edit?/save`, {
			method: 'POST',
			cache: 'no-store',
			body: 'a=1'
		});
		await wrapped(own);
		expect(calls.map(([, i]) => i?.cache)).toEqual(['default', 'default', 'default']);
		expect(calls[0][1]).toMatchObject({ method: 'POST', body });
		// The Request is sent as it was, with the field over it: the fetch reads both.
		expect(calls[2][0]).toBe(own);
		const sent = new Request(calls[2][0] as Request, calls[2][1]);
		expect([sent.cache, sent.method, await sent.text()]).toEqual(['default', 'POST', 'a=1']);
	});

	it('leaves its own no-store read as it was: the build’s version must not come from the HTTP cache', async () => {
		const { calls, wrapped } = seen();
		const init: RequestInit = { cache: 'no-store' };
		await wrapped('/_app/version.json', init);
		await wrapped(new Request(`${ORIGIN}/_app/version.json`, { cache: 'no-store' }));
		await wrapped('/_app/version.json', { ...init, keepalive: true });
		expect(calls[0][1]).toBe(init);
		expect(calls[1][1]).toBeUndefined();
		expect(calls[2][1]).toEqual({ cache: 'no-store', keepalive: false });
	});

	it('leaves another site’s no-store request, and its own other cache modes, as they were', async () => {
		const { calls, wrapped } = seen();
		const init: RequestInit = { cache: 'no-store' };
		await wrapped('https://elsewhere.example/a', init);
		await wrapped(new Request('https://elsewhere.example/b', { cache: 'no-store' }));
		await wrapped('/api/reload', { cache: 'reload' });
		expect(calls[0][1]).toBe(init);
		expect(calls[1][1]).toBeUndefined();
		expect(calls[2][1]).toEqual({ cache: 'reload' });
	});
});
