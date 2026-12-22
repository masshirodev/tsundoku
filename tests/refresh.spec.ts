/**
 * src/lib/refresh.ts: a refresh nobody asked for this moment never takes over
 * a navigation in flight, the same screen's included, and the one after a
 * reader's answer skips only when the screen is being left.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const nav = vi.hoisted(() => ({
	invalidate: vi.fn(async () => {}),
	invalidateAll: vi.fn(async () => {})
}));
const state = vi.hoisted(() => ({
	navigating: { to: null as null | { route: { id: string } } },
	page: { url: new URL('http://x/'), route: { id: '/' } }
}));
vi.mock('$app/navigation', () => nav);
vi.mock('$app/state', () => state);

const { pollWhileVisible, refreshInBackground, refreshUnlessLeaving } =
	await import('$lib/refresh');
const { poll } = await import('$lib/net/poll');

beforeEach(() => {
	nav.invalidate.mockClear();
	nav.invalidateAll.mockClear();
	state.navigating.to = null;
	vi.stubGlobal('location', { pathname: '/' });
});

describe('refreshInBackground', () => {
	it('reloads the key, or everything, when nothing is on its way', async () => {
		await refreshInBackground('tsundoku:start');
		expect(nav.invalidate).toHaveBeenCalledWith('tsundoku:start');
		await refreshInBackground();
		expect(nav.invalidateAll).toHaveBeenCalledTimes(1);
	});

	it('skips while a navigation is on its way, to the same screen too', async () => {
		state.navigating.to = { route: { id: '/' } };
		await refreshInBackground('tsundoku:scan');
		await refreshInBackground();
		expect(nav.invalidate).not.toHaveBeenCalled();
		expect(nav.invalidateAll).not.toHaveBeenCalled();
	});

	it('skips while a back step has moved the address and navigating shows nothing yet', async () => {
		// A popstate moves `location` before any handler runs: a poll's tick in
		// that window would take the back press over.
		vi.stubGlobal('location', { pathname: '/' });
		state.page.url = new URL('http://x/series/7');
		try {
			await refreshInBackground('tsundoku:scan');
			await refreshInBackground();
			expect(nav.invalidate).not.toHaveBeenCalled();
			expect(nav.invalidateAll).not.toHaveBeenCalled();
			// Back on the screen's own address, it refreshes again.
			vi.stubGlobal('location', { pathname: '/series/7' });
			await refreshInBackground();
			expect(nav.invalidateAll).toHaveBeenCalledTimes(1);
		} finally {
			state.page.url = new URL('http://x/');
		}
	});
});

describe('pollWhileVisible', () => {
	/** A document whose visibility a case sets, with the listeners it was given. */
	const doc = vi.hoisted(() => ({
		visibilityState: 'visible' as 'visible' | 'hidden',
		listeners: new Set<() => void>(),
		addEventListener(type: string, f: () => void) {
			if (type === 'visibilitychange') this.listeners.add(f);
		},
		removeEventListener(type: string, f: () => void) {
			if (type === 'visibilitychange') this.listeners.delete(f);
		}
	}));
	const show = (v: 'visible' | 'hidden') => {
		doc.visibilityState = v;
		for (const f of doc.listeners) f();
	};
	beforeEach(() => {
		vi.useFakeTimers();
		doc.visibilityState = 'visible';
		doc.listeners.clear();
		vi.stubGlobal('document', doc);
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it('asks every interval while the tab is shown, and stops when told', async () => {
		const ask = vi.fn(async () => {});
		const stop = pollWhileVisible(1000, ask);
		expect(ask).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1000);
		expect(ask).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(1000);
		expect(ask).toHaveBeenCalledTimes(2);
		stop();
		await vi.advanceTimersByTimeAsync(5000);
		show('visible');
		expect(ask).toHaveBeenCalledTimes(2);
		expect(doc.listeners.size).toBe(0);
	});

	it('asks nothing while the tab is hidden, and once at once when it is shown again', async () => {
		const ask = vi.fn(async () => {});
		const stop = pollWhileVisible(1000, ask);
		show('hidden');
		await vi.advanceTimersByTimeAsync(10_000);
		expect(ask).not.toHaveBeenCalled();
		show('visible');
		expect(ask).toHaveBeenCalledTimes(1);
		// Then on its interval again, not twice over.
		await vi.advanceTimersByTimeAsync(999);
		expect(ask).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(1);
		expect(ask).toHaveBeenCalledTimes(2);
		stop();
	});

	it('waits for an answer before the next ask, however long it takes', async () => {
		let answer = () => {};
		const ask = vi.fn(() => new Promise<void>((r) => (answer = r)));
		const stop = pollWhileVisible(500, ask);
		await vi.advanceTimersByTimeAsync(500);
		expect(ask).toHaveBeenCalledTimes(1);
		// A slow answer: no second ask on top of it, the tab shown again included.
		await vi.advanceTimersByTimeAsync(5000);
		show('visible');
		expect(ask).toHaveBeenCalledTimes(1);
		answer();
		await vi.advanceTimersByTimeAsync(500);
		expect(ask).toHaveBeenCalledTimes(2);
		stop();
	});

	it('keeps asking after a refresh that failed', async () => {
		const ask = vi.fn(async () => {
			throw new Error('away');
		});
		const stop = pollWhileVisible(100, ask);
		await vi.advanceTimersByTimeAsync(300);
		expect(ask).toHaveBeenCalledTimes(3);
		stop();
	});

	it('drives the poll the screens give it: the background refresh skips while leaving', async () => {
		const stop = pollWhileVisible(1000, () => refreshInBackground());
		await vi.advanceTimersByTimeAsync(1000);
		expect(nav.invalidateAll).toHaveBeenCalledTimes(1);
		state.navigating.to = { route: { id: '/series/[id]' } };
		await vi.advanceTimersByTimeAsync(3000);
		expect(nav.invalidateAll).toHaveBeenCalledTimes(1);
		stop();
	});

	it('poll: past maxMs it asks nothing more and says so once', async () => {
		const ask = vi.fn(async () => {});
		const onEnd = vi.fn();
		poll(ask, { everyMs: 1000, maxMs: 3500, onEnd });
		await vi.advanceTimersByTimeAsync(3000);
		expect(ask).toHaveBeenCalledTimes(3);
		expect(onEnd).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(10_000);
		expect(ask).toHaveBeenCalledTimes(3);
		expect(onEnd).toHaveBeenCalledOnce();
		// Ended: a tab shown again asks nothing, and no listener is left behind.
		show('visible');
		expect(ask).toHaveBeenCalledTimes(3);
		expect(doc.listeners.size).toBe(0);
	});

	it('poll: a wait whose time ran out while hidden ends when shown, without asking', async () => {
		const ask = vi.fn(async () => {});
		const onEnd = vi.fn();
		poll(ask, { everyMs: 1000, maxMs: 2500, onEnd });
		show('hidden');
		await vi.advanceTimersByTimeAsync(10_000);
		expect(ask).not.toHaveBeenCalled();
		show('visible');
		expect(ask).not.toHaveBeenCalled();
		expect(onEnd).toHaveBeenCalledOnce();
	});

	it('poll: with pauseHidden off it asks from a hidden tab too, and listens to nothing', async () => {
		const ask = vi.fn(async () => {});
		const stop = poll(ask, { everyMs: 1000, pauseHidden: false });
		expect(doc.listeners.size).toBe(0);
		show('hidden');
		await vi.advanceTimersByTimeAsync(3000);
		expect(ask).toHaveBeenCalledTimes(3);
		stop();
		await vi.advanceTimersByTimeAsync(3000);
		expect(ask).toHaveBeenCalledTimes(3);
	});

	it('poll: atOnce asks as it starts, and refresh runs after each answer', async () => {
		const order: string[] = [];
		const stop = poll(
			async () => {
				order.push('ask');
			},
			{ everyMs: 1000, atOnce: true, refresh: 'background' }
		);
		nav.invalidateAll.mockImplementation(async () => void order.push('refresh'));
		expect(order).toEqual(['ask']);
		await vi.advanceTimersByTimeAsync(1000);
		expect(order).toEqual(['ask', 'refresh', 'ask', 'refresh']);
		stop();
		nav.invalidateAll.mockImplementation(async () => {});
	});
});

describe('refreshUnlessLeaving', () => {
	it('still refreshes for a navigation within the same screen', async () => {
		state.navigating.to = { route: { id: '/' } };
		await refreshUnlessLeaving();
		expect(nav.invalidateAll).toHaveBeenCalledTimes(1);
	});

	it('skips when the screen is being left, by a push or a popstate', async () => {
		state.navigating.to = { route: { id: '/settings' } };
		await refreshUnlessLeaving();
		state.navigating.to = null;
		vi.stubGlobal('location', { pathname: '/history' });
		await refreshUnlessLeaving();
		expect(nav.invalidateAll).not.toHaveBeenCalled();
	});
});
