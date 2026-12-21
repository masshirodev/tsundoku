import { afterNavigate, beforeNavigate, goto, invalidate, invalidateAll } from '$app/navigation';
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
 * screen's included (`/` to `/?shelf=all`), and while a back or forward step
 * has moved the address off this screen.
 *
 * SvelteKit's `invalidate` takes over a navigation in flight just as
 * `invalidateAll` does, and drops it: the tap seems to do nothing. A poll
 * every few seconds then cancels every tap whose screen takes longer than
 * that to load, which is what the web edition's slower answers made
 * routine. A popstate (a ← that is a back link, the system's back) moves
 * `location` before `navigating` shows anything, so `navigating` alone
 * misses that window; the address is asked too, as `refreshUnlessLeaving`
 * asks it. The navigation brings fresh data of its own, and a poll comes
 * round again, so skipping one loses nothing.
 */
export function refreshInBackground(key?: string): Promise<void> {
	if (navigating.to || location.pathname !== page.url.pathname) return Promise.resolve();
	return key ? invalidate(key) : invalidateAll();
}

/**
 * Asks `refresh` again `ms` after its last answer, while the tab is shown,
 * until the returned function is called (a screen's `$effect` returns it).
 *
 * Never on a clock, as `follow` (`$lib/components/library-file/follow.ts`)
 * says: a refresh that takes longer than the wait would be thrown away by
 * the next. While the tab is hidden nothing is asked, since nobody sees the
 * answer and each ask costs the server a read; when it is shown again it
 * asks at once, so the screen does not wait out a whole interval. `refresh`
 * is `refreshInBackground` for a poll, or `refreshUnlessLeaving` where the
 * screen's way out is a back step. The seed of one shared `poll()` for
 * every screen's poll (the small-helpers card).
 */
export function pollWhileVisible(ms: number, refresh: () => Promise<unknown>): () => void {
	let on = true;
	let asking = false;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const shown = () => document.visibilityState !== 'hidden';
	const ask = () => {
		clearTimeout(timer);
		timer = undefined;
		if (!on || asking) return;
		if (!shown()) return; // `visibilitychange` asks when the tab is back.
		asking = true;
		void refresh()
			.catch(() => {})
			.then(() => {
				asking = false;
				wait();
			});
	};
	const wait = () => {
		if (on && timer === undefined) timer = setTimeout(ask, ms);
	};
	const onVisibility = () => {
		if (shown()) ask();
	};
	document.addEventListener('visibilitychange', onVisibility);
	wait();
	return () => {
		on = false;
		clearTimeout(timer);
		document.removeEventListener('visibilitychange', onVisibility);
	};
}

/** A link's own router option, read as SvelteKit reads it: the closest element that names it. */
function linkOption(a: Element, name: string): boolean | undefined {
	const value = a.closest(`[data-sveltekit-${name}]`)?.getAttribute(`data-sveltekit-${name}`);
	if (value === '' || value === 'true') return true;
	if (value === 'off' || value === 'false') return false;
	return undefined;
}

/**
 * Presses a link again when a refresh dropped it (doc/NAVIGATION.md, beside
 * `refreshUnlessLeaving`). Called once, as the root layout starts, so it
 * covers every screen.
 *
 * A form's `use:enhance` calls `invalidateAll` once its answer arrives, and
 * SvelteKit's `invalidateAll`, like `invalidate`, takes over a navigation in
 * flight: the navigation's `complete` rejects with "navigation aborted" and
 * the old screen is drawn again, so a link pressed just after SAVE or REFRESH
 * did nothing. The forms are in every route, so the retry is here, once,
 * and only when nothing else explains the end:
 *
 * - a cancel on purpose (the deploy guard's `nav.cancel()`, which loads the
 *   page whole) rejects with "navigation cancelled" instead, and is left be;
 * - a newer navigation (a second tap, back or forward, a `goto`) aborts it
 *   the same way. SvelteKit runs no `beforeNavigate` for a navigation that
 *   starts while another is on its way, so a newer one is told by
 *   `navigating` naming another destination (still on its way), by an
 *   arrival since the press (`afterNavigate`), or by the address having moved
 *   (back and forward move it first);
 * - only a link: back and forward move the address before the screen loads,
 *   and a `goto` here would push a history entry, while a `goto`'s own
 *   options (`replaceState`, `state`) are not on the navigation to copy;
 * - the address is still where the link was pressed, not where it pointed.
 *
 * The retry is a `goto`, never retried in turn.
 */
export function retryDroppedLinks(): void {
	let arrivals = 0;
	afterNavigate(() => void arrivals++);
	beforeNavigate((nav) => {
		if (nav.type !== 'link' || nav.willUnload || !nav.to) return;
		const to = nav.to;
		const from = location.href;
		const seen = arrivals;
		// The click's own link, for the options SvelteKit took from it.
		const target = (nav as { event?: Event }).event?.target;
		const a = target instanceof Element ? target.closest('a') : null;
		const opts = a
			? {
					replaceState: linkOption(a, 'replacestate') ?? to.url.href === from,
					noScroll: linkOption(a, 'noscroll'),
					keepFocus: linkOption(a, 'keepfocus')
				}
			: {};
		nav.complete.catch((e: unknown) => {
			if (!(e instanceof Error) || e.message !== 'navigation aborted') return;
			if ((navigating.to && navigating.to !== to) || arrivals !== seen) return;
			if (location.href !== from || location.href === to.url.href) return;
			// eslint-disable-next-line svelte/no-navigation-without-resolve -- the link's own resolved address
			void goto(to.url, opts);
		});
	});
}
