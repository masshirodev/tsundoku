/**
 * src/lib/refresh.ts: a refresh nobody asked for this moment never takes over
 * a navigation in flight, the same screen's included, and the one after a
 * reader's answer skips only when the screen is being left.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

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

const { refreshInBackground, refreshUnlessLeaving } = await import('$lib/refresh');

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
