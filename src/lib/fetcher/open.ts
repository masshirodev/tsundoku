/**
 * The fetcher's toolbar button: it opens tsundoku. A tab already on tsundoku
 * is brought forward (its window focused too), so a second library is never
 * started beside the first; otherwise a new tab opens on it. Finding the tab by
 * its URL needs only the host access the fetcher already has, not `tabs`.
 */
import { PRODUCTION_ORIGINS } from './protocol.ts';

export type TabsLike = {
	tabs: {
		query(query: { url: string }): Promise<{ id?: number; windowId?: number }[]>;
		update(tabId: number, options: { active: boolean }): Promise<unknown>;
		create(options: { url: string; active: boolean }): Promise<unknown>;
	};
	windows?: { update(windowId: number, options: { focused: boolean }): Promise<unknown> };
};

/** Where the button leads: tsundoku's own address. */
export const TSUNDOKU_HOME = `${PRODUCTION_ORIGINS[0]}/`;

export async function openTsundoku(api: TabsLike): Promise<'focused' | 'opened'> {
	const [tab] = await api.tabs.query({ url: `${PRODUCTION_ORIGINS[0]}/*` });
	if (tab?.id !== undefined) {
		await api.tabs.update(tab.id, { active: true });
		// Firefox for Android has no windows; the tab is enough there.
		if (tab.windowId !== undefined && api.windows)
			await api.windows.update(tab.windowId, { focused: true });
		return 'focused';
	}
	await api.tabs.create({ url: TSUNDOKU_HOME, active: true });
	return 'opened';
}
