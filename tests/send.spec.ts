/**
 * src/lib/net/send.ts: the client's one request. What an answer means (taken,
 * refused, nobody answered), and the time limit that ends a request a
 * workstation never answers.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ANSWER_MS, send } from '../src/lib/net/send';

const json = (body: unknown, status = 200, more: ResponseInit = {}) =>
	new Response(JSON.stringify(body), {
		status,
		...more,
		headers: { 'content-type': 'application/json', ...(more.headers ?? {}) }
	});

/** A fetch that answers [res], read as the browser hands it over. */
const answering = (res: Response | (() => Response), redirected = false) =>
	vi.fn(async () => {
		const r = typeof res === 'function' ? res() : res;
		if (redirected) Object.defineProperty(r, 'redirected', { value: true });
		return r;
	}) as unknown as typeof fetch;

/** A fetch whose server takes the request and never answers, until the signal gives up. */
const stalling = () =>
	vi.fn(
		(_url: string | URL | Request, init?: RequestInit) =>
			new Promise<Response>((_, no) =>
				init?.signal?.addEventListener('abort', () => no(new DOMException('aborted', 'AbortError')))
			)
	) as unknown as typeof fetch;

afterEach(() => {
	vi.useRealTimers();
});

describe('send', () => {
	it('an answer: taken, its status and its JSON body', async () => {
		const a = await send('/api/x', { method: 'POST' }, answering(json({ saved: true })));
		expect(a).toMatchObject({
			ok: true,
			status: 200,
			body: { saved: true },
			lost: false,
			redirected: false
		});
		expect(a.res).toBeInstanceOf(Response);
	});

	it('a refusal is answered, not lost: the workstation spoke', async () => {
		const a = await send('/api/x', { method: 'POST' }, answering(json({ message: 'no' }, 404)));
		expect(a).toMatchObject({ ok: false, status: 404, lost: false, body: { message: 'no' } });
	});

	it('a stall is given up at the limit, and is nobody answering', async () => {
		vi.useFakeTimers();
		const fetcher = stalling();
		let done: Awaited<ReturnType<typeof send>> | null = null;
		void send('/api/x', { method: 'POST' }, fetcher).then((a) => (done = a));
		await vi.advanceTimersByTimeAsync(ANSWER_MS - 1);
		expect(done).toBeNull();
		await vi.advanceTimersByTimeAsync(1);
		expect(done).toEqual({
			ok: false,
			status: null,
			body: null,
			lost: true,
			redirected: false,
			res: null
		});
	});

	it('a limit of its own, and a body that stalls past it is no answer either', async () => {
		vi.useFakeTimers();
		// Headers in time, then a body that never ends: the write may have landed.
		const fetcher = vi.fn(async (_u: string, init?: RequestInit) => {
			const body = new ReadableStream({
				start(c) {
					c.enqueue(new TextEncoder().encode('{"saved":'));
					init?.signal?.addEventListener('abort', () =>
						c.error(new DOMException('aborted', 'AbortError'))
					);
				}
			});
			return new Response(body, { headers: { 'content-type': 'application/json' } });
		}) as unknown as typeof fetch;
		let done: Awaited<ReturnType<typeof send>> | null = null;
		void send('/api/x', { timeoutMs: 500 }, fetcher).then((a) => (done = a));
		await vi.advanceTimersByTimeAsync(499);
		expect(done).toBeNull();
		await vi.advanceTimersByTimeAsync(1);
		expect(done).toMatchObject({ ok: false, status: null, lost: true });
	});

	it("until: 'headers' ends the limit at the headers and leaves the body to the caller", async () => {
		vi.useFakeTimers();
		let push!: (s: string) => void;
		let close!: () => void;
		const fetcher = vi.fn(async (_u: string, init?: RequestInit) => {
			const body = new ReadableStream<Uint8Array>({
				start(c) {
					push = (s) => c.enqueue(new TextEncoder().encode(s));
					close = () => c.close();
					init?.signal?.addEventListener('abort', () => c.error(new Error('cut')));
				}
			});
			return new Response(body, { headers: { 'content-type': 'application/epub+zip' } });
		}) as unknown as typeof fetch;
		const a = await send('/file', { timeoutMs: 500, until: 'headers' }, fetcher);
		expect(a).toMatchObject({ ok: true, status: 200, body: null, lost: false });
		const text = a.res!.text();
		// A download slower than the limit many times over is not cut.
		push('a');
		await vi.advanceTimersByTimeAsync(5_000);
		push('b');
		close();
		expect(await text).toBe('ab');
	});

	it('a plain-text 503 in a tab is the relay saying the server went: lost, not refused', async () => {
		const plain = () => new Response('gone with its tab', { status: 503 });
		for (const on of ['web', 'local'] as const) {
			const a = await send('/api/x', { method: 'POST', on }, answering(plain));
			expect(a).toMatchObject({ ok: false, status: 503, lost: true });
			// The app's own 503 is JSON, and is the server speaking.
			const own = await send('/api/x', { method: 'POST', on }, answering(json({}, 503)));
			expect(own).toMatchObject({ ok: false, status: 503, lost: false });
		}
		// On a computer the workstation itself said 503.
		const self = await send('/api/x', { method: 'POST', on: 'self' }, answering(plain));
		expect(self).toMatchObject({ ok: false, status: 503, lost: false });
	});

	it('a redirected answer (the sign-in page) is not taken', async () => {
		const page = () =>
			new Response('<html>sign in</html>', { headers: { 'content-type': 'text/html' } });
		const a = await send('/api/x', { method: 'POST' }, answering(page, true));
		expect(a).toMatchObject({ ok: false, status: 200, redirected: true, body: null });
	});

	it('a form action is taken by its own type: a failure answered 200 or 400 is not', async () => {
		const action = { method: 'POST', headers: { 'x-sveltekit-action': 'true' } };
		const ok = await send('/?/rate', action, answering(json({ type: 'success', status: 200 })));
		expect(ok.ok).toBe(true);
		// An action that redirects has done its work (HIDE with reveal off goes home).
		const away = await send(
			'/?/hide',
			action,
			answering(json({ type: 'redirect', location: '/' }))
		);
		expect(away.ok).toBe(true);
		const failed = await send(
			'/?/rate',
			action,
			answering(json({ type: 'failure', status: 400, data: '[]' }, 400))
		);
		expect(failed).toMatchObject({ ok: false, status: 400, lost: false });
		// SvelteKit answers an action's `fail()` with 200 when the request says it is enhanced.
		const failed200 = await send(
			'/?/rate',
			action,
			answering(json({ type: 'failure', status: 400 }))
		);
		expect(failed200.ok).toBe(false);
		const thrown = await send(
			'/?/rate',
			action,
			answering(json({ type: 'error', error: { message: 'Not Found' } }, 404))
		);
		expect(thrown).toMatchObject({ ok: false, status: 404 });
	});

	it("a caller's own signal ends the request too", async () => {
		const c = new AbortController();
		const pending = send('/api/x', { signal: c.signal }, stalling());
		c.abort();
		expect(await pending).toMatchObject({ ok: false, status: null, lost: true });
	});
});
