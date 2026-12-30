/**
 * The app's own ← buttons go back the way the browser's back does
 * (doc/NAVIGATION.md, "How a back link decides"): one step back in history
 * when the entry behind this one is the app's, and the link's own address,
 * in place of this entry, when nothing of the app is behind (a new tab, a
 * bookmark, an arrival from another site). Going back keeps the screen as it
 * was left (its snapshot, its URL), which a fresh copy of it would not.
 *
 * Where each history entry was is noted as the app arrives on it, by
 * SvelteKit's own index in `history.state`, and kept for the tab in
 * sessionStorage. The entry the screen drawn arrived on is kept too, with the
 * navigation that drew it, and so is the entry of a back or forward trip still
 * on its way: a ← that ends a wait decides by them (`leftDrawn`,
 * `stayOnDrawn`). The decisions are the pure
 * functions below, over those indexes and those notes; the rest of this file
 * only reads and writes them.
 */

import { goto } from '$app/navigation';
import type { ActionResult, NavigationType, SubmitFunction } from '@sveltejs/kit';
import { m } from './paraglide/messages.js';

const KEY = 'tsundoku.history';
const INDEX = 'sveltekit:history';
/**
 * SvelteKit's navigation index: one per navigation, the same on every entry
 * the screen it drew adds without one (a hash link, a shallow `pushState`).
 */
const NAVIGATION = 'sveltekit:navigation';
/** How many entries behind the current one are kept: more than anyone walks back. */
export const KEEP = 200;

/** One history entry the app arrived on. */
export type Note = {
	href: string;
	/**
	 * The entry behind this one, when that is not the index before it. Only
	 * the first entry of a page the browser loaded whole has one: SvelteKit
	 * starts such a page's index at `Date.now()`, not at the last index plus
	 * one, so the entry behind it is the last one this tab noted.
	 */
	prev?: number;
};

export type Notes = {
	/** The index this tab noted last, in any page: a whole load's predecessor. */
	last: number | null;
	at: Record<number, Note>;
};

/** How this note came about. */
export type Arrival =
	/** The first note of a page the browser loaded whole: a forward arrival, a reload, a return. */
	| { kind: 'load'; fromApp: boolean }
	/** A navigation inside a page already running, or one restored from the back-forward cache. */
	| { kind: 'move'; lastHere: number | null };

export const emptyNotes = (): Notes => ({ last: null, at: {} });

/** The entry behind entry `i`, as noted, or null when nothing of the app is behind it. */
export function behind(i: number | null, notes: Notes): { index: number; href: string } | null {
	if (i === null) return null;
	const k = notes.at[i]?.prev ?? i - 1;
	const n = notes.at[k];
	return n ? { index: k, href: n.href } : null;
}

/**
 * Notes that entry `i` shows `href`. A whole load whose entry is already
 * noted is a reload or a return, and keeps what was behind it. A new one
 * arrived from the last entry this tab noted, when the app sent it here (the
 * referrer is the app's: a tag page, a server's redirect) and that entry is
 * older than it; anything else (a bookmark, a typed address, another site)
 * has nothing of the app behind it. Inside a running page, one step on from
 * the last note is a new entry (a push), whose predecessor is the index
 * before; anything else is a replace or a step through history, which keeps
 * what was behind. Then only the entries this one can walk back to are kept,
 * `KEEP` of them at most: the rest are entries history has dropped, or ahead.
 */
export function noted(notes: Notes, i: number, href: string, how: Arrival): Notes {
	const at = { ...notes.at };
	const was = at[i];
	if (how.kind === 'load') {
		if (was) at[i] = { ...was, href };
		else {
			const from = notes.last;
			at[i] =
				how.fromApp && from !== null && from < i && at[from] ? { href, prev: from } : { href };
		}
	} else if (how.lastHere !== null && i === how.lastHere + 1) at[i] = { href };
	else at[i] = was ? { ...was, href } : { href };
	const kept: Record<number, Note> = { [i]: at[i] };
	let k: number | null = i;
	for (let n = 0; n < KEEP && k !== null; n++) {
		const b = behind(k, { last: null, at });
		if (!b || kept[b.index]) break;
		kept[b.index] = at[b.index];
		k = b.index;
	}
	return { last: i, at: kept };
}

/**
 * What a back link says: its own name when the entry behind shows the screen
 * it names (the same path), or when nothing is behind and it opens that
 * screen itself; `BACK` when the step lands on another screen. The words
 * only: where it goes is `behind`'s.
 */
export function backWords(target: URL, behindHref: string | null): 'named' | 'back' {
	if (behindHref === null) return 'named';
	const b = new URL(behindHref);
	return b.origin === target.origin && b.pathname === target.pathname ? 'named' : 'back';
}

// ---- the tab's notes --------------------------------------------------------------------

function index(): number | null {
	const i = (history.state as Record<string, unknown> | null)?.[INDEX];
	return typeof i === 'number' ? i : null;
}

function navigation(): number | null {
	const n = (history.state as Record<string, unknown> | null)?.[NAVIGATION];
	return typeof n === 'number' ? n : null;
}

/** The notes as kept. An older tab kept a bare map of index to address: read as such. */
export function parseNotes(raw: string | null): Notes {
	try {
		const v = JSON.parse(raw ?? 'null') as unknown;
		if (!v || typeof v !== 'object') return emptyNotes();
		if ('at' in v && v.at && typeof v.at === 'object') {
			const last = (v as { last?: unknown }).last;
			return {
				last: typeof last === 'number' ? last : null,
				at: v.at as Record<number, Note>
			};
		}
		const at: Record<number, Note> = {};
		for (const [k, href] of Object.entries(v)) if (typeof href === 'string') at[+k] = { href };
		return { last: null, at };
	} catch {
		return emptyNotes();
	}
}

function load(): Notes {
	try {
		return parseNotes(sessionStorage.getItem(KEY));
	} catch {
		return emptyNotes();
	}
}

/**
 * The last index this page noted; null until its first note, which is a whole
 * load's. Every landing notes (the root layout's `afterNavigate`), and so does
 * a return from the back-forward cache, so this is also the entry of the
 * screen drawn, while another is still on its way: what `stayOnDrawn` steps
 * back to.
 */
let lastHere: number | null = null;
/**
 * The navigation that drew the screen on `lastHere`: an entry it added without
 * a navigation is still that screen's, though nothing noted it.
 */
let lastDrawn: number | null = null;
const watchers = new Set<() => void>();

function note(how: Arrival): void {
	// Something landed: no trip and no step is on its way any more.
	tripAt = null;
	steppedFrom = null;
	const i = index();
	if (i === null) return;
	const notes = noted(load(), i, location.href, how);
	lastHere = i;
	lastDrawn = navigation();
	try {
		sessionStorage.setItem(KEY, JSON.stringify(notes));
	} catch {
		// Private mode or full: a back link then finds nothing behind and opens its address.
	}
	for (const w of watchers) w();
}

const sameOrigin = (href: string) => {
	try {
		return href !== '' && new URL(href).origin === location.origin;
	} catch {
		return false;
	}
};

/** Note where this history entry is. Called after every navigation (the root layout's `afterNavigate`). */
export function noteVisit(): void {
	note(
		lastHere === null
			? { kind: 'load', fromApp: sameOrigin(document.referrer) }
			: { kind: 'move', lastHere }
	);
}

// A page the back-forward cache restores runs no navigation, and so no note:
// without one, the tab's `last` would still name the page it left.
if (typeof window !== 'undefined')
	window.addEventListener('pageshow', (e) => {
		if (e.persisted && lastHere !== null) note({ kind: 'move', lastHere: null });
	});

/** The entry behind the current one, or null: what a back link decides on. */
export const entryBehind = () => behind(index(), load());

/**
 * The entry a back or forward trip still on its way stands on, as the root
 * layout's `beforeNavigate` saw it (`noteNavigation`); null for a tap, a link
 * or a `goto`, and once anything lands. A trip moves the window first, so its
 * own entry is the window's already when `beforeNavigate` runs; a push moves
 * it only once its load answers. SvelteKit runs no `beforeNavigate` for a
 * navigation that starts while another is on its way (a back taken during a
 * wait), so the window can have moved on since: what counts is whether it is
 * still on this entry (`leftDrawn`).
 */
let tripAt: number | null = null;

/** The entry `stayOnDrawn` stepped back from, until something lands. */
let steppedFrom: number | null = null;

/** The root layout's `beforeNavigate` says how each navigation comes, and nothing else does. */
export function noteNavigation(type: NavigationType): void {
	tripAt = type === 'popstate' ? index() : null;
}

/**
 * Where the window is while a screen is still on its way, against the entry
 * of the screen drawn (`drawn`, drawn by navigation `drawnBy`) and of a back
 * or forward trip on its way (`trip`); `now` and `nowBy` are the window's.
 * `steps` is the `history.go` delta to the drawn entry (positive forward): 0
 * while the window is on an entry of the drawn screen, and when an index is
 * unknown, so no step is ever `history.go(0)` or `go(NaN)`, both reloads.
 * `onTrip` says whether the window is on the trip's own entry.
 *
 * A tap or a link leaves the window on the drawn entry until its load
 * answers; a trip moves it to the trip's entry at once; a back or forward
 * taken during the wait moves it to an entry that is neither. Each of those is
 * another navigation's entry. An entry the drawn screen added without a
 * navigation (a hash link: SvelteKit gives it the next history index and the
 * same navigation index, and nothing lands, so nothing notes it) is the drawn
 * screen's own, and a step from it would be one SvelteKit takes without a
 * navigation, which ends no wait. With a navigation index unknown, the
 * history index decides alone.
 */
export function leftDrawn(
	now: number | null,
	drawn: number | null,
	trip: number | null,
	nowBy: number | null,
	drawnBy: number | null
): { steps: number; onTrip: boolean } {
	const sameScreen = nowBy !== null && nowBy === drawnBy;
	return {
		steps: now !== null && drawn !== null && !sameScreen ? drawn - now : 0,
		onTrip: trip !== null && now === trip
	};
}

/** `leftDrawn` for this tab, now. */
export const leftDrawnNow = () => leftDrawn(index(), lastHere, tripAt, navigation(), lastDrawn);

/**
 * Ends a wait on the screen drawn, asking the workstation nothing: the stalled
 * band's ← BACK, and the series outline's away from a trip (doc/WAITING.md,
 * "Not answering"). While the window is on an entry of the drawn screen (its
 * own, or one a hash link added), a navigation to the address it shows, in its
 * place: the window's, not the page's, since a screen that took a parameter
 * off its own address (the search's `go=1`, by `replaceState`) moved the
 * window and not `page`. Once the window has moved to another navigation's
 * entry, that entry is the destination's, and a navigation in its place would
 * write the screen over it: so a step back through history to the drawn
 * entry, as far as the window moved, which SvelteKit lands on the page it
 * still holds. With an index unknown, `drawnHref` (the page's address) in
 * place. A second call before the step is taken (the window still on the
 * entry it left: `history.state` moves only once the traversal ends) would
 * step as far again, past the screen, and does nothing.
 */
export function stayOnDrawn(drawnHref: string): void {
	const now = index();
	const by = navigation();
	if (steppedFrom !== null && now === steppedFrom) return;
	const { steps } = leftDrawn(now, lastHere, tripAt, by, lastDrawn);
	if (steps !== 0) {
		steppedFrom = now;
		history.go(steps);
		return;
	}
	const onDrawn = now === lastHere || (by !== null && by === lastDrawn);
	const here = onDrawn ? location.href : drawnHref;
	// eslint-disable-next-line svelte/no-navigation-without-resolve -- the current URL, or the page's
	void goto(here, { replaceState: true, noScroll: true, keepFocus: true });
}

/** How far `stepsBack` looks. */
const REACH = 10;

/**
 * How many steps back the nearest entry showing `target`'s screen (the same
 * path) is, walking the notes back from entry `i`, or null.
 */
export function stepsBack(i: number | null, notes: Notes, target: URL): number | null {
	let k = i;
	for (let n = 1; n <= REACH; n++) {
		const b = behind(k, notes);
		if (!b) return null;
		const u = new URL(b.href);
		if (u.origin === target.origin && u.pathname === target.pathname) return n;
		k = b.index;
	}
	return null;
}

/**
 * Not for a back link: for leaving a screen an action just ended (DELETE on
 * the series, or on the end page), where one step back could land on the
 * reader of what was deleted. Those go back over it to the screen they name
 * (doc/NAVIGATION.md, "Screens that are gone").
 */
export const stepsBackTo = (target: URL) => stepsBack(index(), load(), target);

/**
 * Not a ←: a way on that names a screen (the end page's WORK and LIBRARY),
 * which goes back over history to that screen when it is a few entries back,
 * so it comes back as it was left, and otherwise opens it as a link does.
 * A ← is `backLink`, one step; these name where they go, wherever it is.
 */
export function returnLink(a: HTMLAnchorElement) {
	const click = (e: MouseEvent) => {
		if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)
			return;
		const steps = stepsBackTo(new URL(a.href, location.href));
		if (steps === null) return;
		e.preventDefault();
		history.go(-steps);
	};
	a.addEventListener('click', click);
	return { destroy: () => a.removeEventListener('click', click) };
}

/**
 * A back link: a plain click goes one step back in history when the app is
 * behind, else opens the link's address in place of this entry. Pushed, the
 * address would put this screen behind it, and its own ← would come back
 * here: two screens opening each other for good.
 *
 * Its words follow `backWords`: a `[data-back-word]` inside it says `BACK`,
 * and its `aria-label` says `Back` (`backLabel`), while the step lands on a
 * screen other than the one it names. `word` and `label` are the names, when
 * they change with the page; left out, they are the link's own as the server
 * drew them. `back` is the other-screen word on a translated screen (HELP,
 * GET STARTED), `BACK` when left out. The `aria-label`'s word has no option:
 * every labelled ← already carries its name as a message, so its other-screen
 * word is the reader's language too, said each time the link decides.
 * The link keeps the width its name gave it, so the bar does not move.
 */
export type BackNames = { word?: string; label?: string; back?: string };

/**
 * A labelled ←'s `aria-label`: `Back` (`Voltar`) while the step lands on
 * another screen, its own name while it lands on the one it names. Said when
 * asked, never at import, so it follows the language of the moment.
 */
export const backLabel = (now: 'named' | 'back', label: string): string =>
	now === 'back' ? m.name_back_label() : label;

export function backLink(a: HTMLAnchorElement, names: BackNames = {}) {
	const span = () => a.querySelector<HTMLElement>('[data-back-word]');
	let word = names.word ?? span()?.textContent ?? null;
	let label = names.label ?? a.getAttribute('aria-label');
	let back = names.back ?? 'BACK';
	let shown: 'named' | 'back' = 'named';
	const apply = () => {
		const now = backWords(new URL(a.href, location.href), entryBehind()?.href ?? null);
		const s = span();
		if (now === 'back' && shown === 'named' && s) {
			a.style.minWidth = '';
			a.style.minWidth = `${a.getBoundingClientRect().width}px`;
		}
		if (now === 'named') a.style.minWidth = '';
		if (s && word !== null) s.textContent = now === 'back' ? back : word;
		if (label !== null) a.setAttribute('aria-label', backLabel(now, label));
		shown = now;
	};
	const click = (e: MouseEvent) => {
		if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)
			return;
		e.preventDefault();
		goBackTo(a.href);
	};
	a.addEventListener('click', click);
	watchers.add(apply);
	apply();
	return {
		update(next: BackNames = {}) {
			if (next.word !== undefined) word = next.word;
			if (next.label !== undefined) label = next.label;
			if (next.back !== undefined) back = next.back;
			// After the page's own updates to the same attribute and text, which this one decides on.
			queueMicrotask(() => {
				shown = 'named';
				a.style.minWidth = '';
				apply();
			});
		},
		destroy: () => {
			a.removeEventListener('click', click);
			watchers.delete(apply);
		}
	};
}

/**
 * A back link's click, for code that leaves a screen by itself (the player's
 * BACK and Escape): one step back when the app is behind, else `href` in
 * place of this entry. Pushed instead, the left screen would stay behind it
 * and the next BACK would open it again (the player, from the TV's remote).
 */
export function goBackTo(href: string): void {
	if (entryBehind()) history.back();
	// eslint-disable-next-line svelte/no-navigation-without-resolve -- the caller's resolved href
	else void goto(href, { replaceState: true });
}

/**
 * Follow an action's redirect in place of the screen it was sent from, rather
 * than on top of it. For actions that end what their screen shows (grouping a
 * singleton away, UNGROUP, taking out or moving a series' last book, HIDE,
 * deleting a series' last book): pushed, the old screen stays in history and
 * the system's back lands on a 404 (doc/NAVIGATION.md, "Screens that are gone").
 * Anything but a redirect is handled as `use:enhance` would.
 */
export async function settleReplacing({
	result,
	update
}: {
	result: ActionResult;
	update: () => Promise<void>;
}): Promise<void> {
	if (result.type === 'redirect')
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- our own action's redirect
		await goto(result.location, { replaceState: true, invalidateAll: true });
	else await update();
}

/** `use:enhance={replacing}`: see `settleReplacing`. */
export const replacing: SubmitFunction = () => settleReplacing;
