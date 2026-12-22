import { existingBucket } from './base';

/**
 * `tsundoku-screens` (doc/OFFLINE.md, "The service worker"): the last copy of
 * each screen, kept by the service worker from the network and used only
 * when the workstation can't be reached. Only the worker writes it; the
 * sweep deletes it whole.
 */
export const SCREENS = 'tsundoku-screens';

/**
 * Whether a screen's answer may be kept for when the network fails: `ok`, of
 * this origin (`basic`), and not marked `no-store`. That last one keeps out
 * everything rendered while reveal is on (the hook marks it so) and every
 * `__data.json` (SvelteKit marks each one `private, no-store`), so only a
 * screen's document is kept.
 *
 * Not `readerCopy`: that one reads a reader's `__data.json` and keeps it, and
 * judges only a reader page, which a keep pass asked for by name. A screen is
 * whatever was navigated to, kept as it passes through the worker.
 */
export const storable = (res: Response) =>
	res.ok && res.type === 'basic' && !/no-store/.test(res.headers.get('cache-control') ?? '');

/** Whether a copy of the screen at `path` is kept, whatever its query. */
export async function kept(path: string): Promise<boolean> {
	const cache = await existingBucket(SCREENS);
	return !!(cache && (await cache.match(path, { ignoreSearch: true })));
}
