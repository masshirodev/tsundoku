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

	// The reads the server in the tab answers that a screen asks with no-store (web/keepalive.js, OWN_READS).
	const SAVE = `/api/library-file/${'0123456789abcdef'.repeat(2)}`;
	describe.each([
		['SAVE THIS LIBRARY’s progress', SAVE, '?got=1048576'],
		['SETTINGS’ TV code', '/settings/tv', '?x=1'],
		['UPDATE’s loop', '/api/updates', '?x=1']
	])('its own read of %s', (_, path, query) => {
		it('goes with the default cache mode, however it is asked', async () => {
			const { calls, wrapped } = seen();
			await wrapped(path, { cache: 'no-store' });
			await wrapped(`${ORIGIN}${path}`, { cache: 'no-store' });
			await wrapped(`${path}${query}`, { cache: 'no-store' });
			await wrapped(new Request(`${ORIGIN}${path}${query}`, { cache: 'no-store' }));
			await wrapped(path, { cache: 'no-store', method: 'HEAD' });
			expect(calls.map(([, i]) => i?.cache)).toEqual([
				'default',
				'default',
				'default',
				'default',
				'default'
			]);
			expect(calls[4][1]).toMatchObject({ method: 'HEAD' });
			// The Request alone, sent as it was with the field over it.
			const sent = new Request(calls[3][0] as Request, calls[3][1]);
			expect([sent.cache, new URL(sent.url).search]).toEqual(['default', query]);
		});

		it('keeps no-store on another site’s address of the same path', async () => {
			const { calls, wrapped } = seen();
			const init: RequestInit = { cache: 'no-store' };
			await wrapped(`https://elsewhere.example${path}${query}`, init);
			await wrapped(new Request(`https://elsewhere.example${path}`, { cache: 'no-store' }));
			expect(calls[0][1]).toBe(init);
			expect(calls[1][1]).toBeUndefined();
		});
	});

	it('keeps no-store on a lookalike and on any other read of its own, the build’s version included', async () => {
		const { calls, wrapped } = seen();
		const reads = [
			'/settings/tvx',
			'/settings/tv/x',
			'/api/updatesx',
			'/api/library-file/undo/0123456789abcdef0123456789abcdef',
			'/api/library-file/reminder',
			`${SAVE}0`,
			'/api/wifi',
			'/api/browse/webview',
			'/downloads/search/ask?q=x',
			'/_app/version.json',
			'/_app/settings/tv'
		];
		const inits = reads.map(() => ({ cache: 'no-store' }) as RequestInit);
		for (const [i, r] of reads.entries()) await wrapped(r, inits[i]);
		// HEAD is a read as GET is: unlisted, it keeps its mode too.
		const head: RequestInit = { cache: 'no-store', method: 'HEAD' };
		await wrapped('/_app/version.json', head);
		expect(calls.map(([, i]) => i)).toEqual([...inits, head]);
		calls.forEach(([, i], n) => expect(i).toBe([...inits, head][n]));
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
