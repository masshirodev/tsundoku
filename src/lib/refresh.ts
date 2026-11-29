import { invalidateAll } from '$app/navigation';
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
