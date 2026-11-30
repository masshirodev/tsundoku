import { describe, expect, it } from 'vitest';
import { openTsundoku, TSUNDOKU_HOME, type TabsLike } from '../src/lib/fetcher/open';

// The fetcher's toolbar button (src/lib/fetcher/open.ts): tsundoku's tab if one
// is open, a new one if not.
function fake(tabs: { id?: number; windowId?: number }[], withWindows = true) {
	const calls: string[] = [];
	const api: TabsLike = {
		tabs: {
			query: async (q) => (calls.push(`query ${q.url}`), tabs),
			update: async (id) => calls.push(`update ${id}`),
			create: async (o) => calls.push(`create ${o.url}`)
		},
		...(withWindows ? { windows: { update: async (id) => calls.push(`focus ${id}`) } } : {})
	};
	return { api, calls };
}

describe('openTsundoku', () => {
	it('opens tsundoku in a new tab when none is open', async () => {
		const { api, calls } = fake([]);
		expect(await openTsundoku(api)).toBe('opened');
		expect(calls).toEqual(['query https://tsundoku.lt/*', `create ${TSUNDOKU_HOME}`]);
		expect(TSUNDOKU_HOME).toBe('https://tsundoku.lt/');
	});

	it('brings an open tsundoku tab and its window forward instead', async () => {
		const { api, calls } = fake([
			{ id: 7, windowId: 3 },
			{ id: 9, windowId: 4 }
		]);
		expect(await openTsundoku(api)).toBe('focused');
		expect(calls).toEqual(['query https://tsundoku.lt/*', 'update 7', 'focus 3']);
	});

	it('only selects the tab where there are no windows (Firefox for Android)', async () => {
		const { api, calls } = fake([{ id: 7, windowId: 3 }], false);
		expect(await openTsundoku(api)).toBe('focused');
		expect(calls).toEqual(['query https://tsundoku.lt/*', 'update 7']);
	});
});
