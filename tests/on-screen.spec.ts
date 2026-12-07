/**
 * `use:onScreen` (src/lib/on-screen.ts): a row's icon is asked for once the
 * row comes near the screen, once, and never for a row gone before it did.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

type Callback = (entries: { target: object; isIntersecting: boolean }[]) => void;
let made: { callback: Callback; options: unknown; watched: Set<object> }[] = [];

class FakeObserver {
	watched = new Set<object>();
	constructor(
		public callback: Callback,
		public options: unknown
	) {
		made.push(this);
	}
	observe(t: object) {
		this.watched.add(t);
	}
	unobserve(t: object) {
		this.watched.delete(t);
	}
}

afterEach(() => {
	vi.unstubAllGlobals();
	vi.resetModules();
	made = [];
});

async function load() {
	vi.stubGlobal('IntersectionObserver', FakeObserver);
	return (await import('$lib/on-screen')).onScreen;
}

describe('onScreen', () => {
	it('calls back the first time the element comes near, then stops watching it', async () => {
		const onScreen = await load();
		const a = {} as Element;
		const seen = vi.fn();
		onScreen(a, seen);
		expect(made).toHaveLength(1);
		expect(made[0].options).toEqual({ rootMargin: '400px 0px' });
		made[0].callback([{ target: a, isIntersecting: false }]);
		expect(seen).not.toHaveBeenCalled();
		made[0].callback([{ target: a, isIntersecting: true }]);
		made[0].callback([{ target: a, isIntersecting: true }]);
		expect(seen).toHaveBeenCalledTimes(1);
		expect(made[0].watched.has(a)).toBe(false);
	});

	it('shares one observer, and forgets an element destroyed before it was seen', async () => {
		const onScreen = await load();
		const a = {} as Element;
		const b = {} as Element;
		const seenA = vi.fn();
		const seenB = vi.fn();
		const handle = onScreen(a, seenA);
		onScreen(b, seenB);
		expect(made).toHaveLength(1);
		handle.destroy?.();
		expect(made[0].watched.has(a)).toBe(false);
		made[0].callback([
			{ target: a, isIntersecting: true },
			{ target: b, isIntersecting: true }
		]);
		expect(seenA).not.toHaveBeenCalled();
		expect(seenB).toHaveBeenCalledTimes(1);
	});

	it('with no IntersectionObserver, shows at once', async () => {
		vi.stubGlobal('IntersectionObserver', undefined);
		const { onScreen } = await import('$lib/on-screen');
		const seen = vi.fn();
		expect(onScreen({} as Element, seen)).toEqual({});
		expect(seen).toHaveBeenCalledTimes(1);
	});
});
