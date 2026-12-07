import { invalidate, invalidateAll } from '$app/navigation';
import { navigating, page } from '$app/state';

/**
 * Reloads the screen's data, unless a navigation off it has begun
 * (doc/NAVIGATION.md, "How a back link decides").
 *
 * SvelteKit's `invalidateAll` takes over a navigation in flight and cancels
 * it, then redraws the screen it was called from. A ← that is a back link is a
 * `history.back()`, whose popstate moves the address at once while the screen
 * behind loads, so an answer or a poll that refreshed in that window left the
 * address on the screen behind and the old screen drawn (SETTINGS' arrival
 * check-in, a backup's progress poll). A popstate moves `location` before any
 * handler runs; a push shows in `navigating` once its route is known.
 *
 * Kept apart from `back.ts`, whose rules are unit-tested with only
 * `$app/navigation` stood in for.
 */
export function refreshUnlessLeaving(): Promise<void> {
	const leaving =
		location.pathname !== page.url.pathname ||
		(!!navigating.to && navigating.to.route.id !== page.route.id);
	return leaving ? Promise.resolve() : invalidateAll();
}

/**
 * A refresh nobody asked for this moment (a poll, reading progress sent once
 * the tab is back), skipped while any navigation is on its way, the same
 * screen's included (`/` to `/?shelf=all`).
 *
 * SvelteKit's `invalidate` takes over a navigation in flight just as
 * `invalidateAll` does, and drops it: the tap seems to do nothing. A poll
 * every few seconds then cancels every tap whose screen takes longer than
 * that to load, which is what the web edition's slower answers made
 * routine. The navigation brings fresh data of its own, and a poll comes
 * round again, so skipping one loses nothing.
 */
export function refreshInBackground(key?: string): Promise<void> {
	if (navigating.to) return Promise.resolve();
	return key ? invalidate(key) : invalidateAll();
}
