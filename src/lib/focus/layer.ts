/**
 * The focus layer: one key listener for the whole app, arrow keys moving focus
 * by geometry, and a scope per sheet (doc/FOCUS.md).
 *
 * Installed once from the root layout. A screen does not opt in; a screen that
 * already reads the arrows itself (the readers, the player's picture) opts out
 * by putting `data-focus-off` on its root, and a sheet is a scope by putting
 * `use:focusScope` on its own element.
 *
 * The remote's own three verbs are here too (doc/TV.md): OK held or MENU
 * opens the focused thing's long-press options through the same `contextmenu`
 * its pointer path listens for, and BACK closes what is open, then climbs, then
 * leaves -- `window.tsundokuBack()` for the app, which a WebView hands BACK to
 * rather than to the page.
 */

import {
	canScroll,
	directionOf,
	nextInDirection,
	SCROLL_SLACK,
	stepInSection,
	type Direction,
	type ScrollView
} from './geometry';
import {
	FOCUSABLE,
	focusablesIn,
	isFocusable,
	isVisible,
	keepsArrow,
	keepsLetter,
	rectOf
} from './dom';
import { browserOwns, isBackKey, isOkKey, isOptionsKey, letterDirection, OkPress } from './keys';
import { TV } from '$lib/device.svelte';

type Scope = {
	node: HTMLElement;
	/** What opened it, put back when it closes. */
	restoreTo: HTMLElement | null;
	/** A dialog inside a screen that reads its own keys (a reader's page menu). */
	force: boolean;
};

declare global {
	interface Window {
		/** BACK in the page, for the Android app (doc/TV.md). */
		tsundokuBack?: () => boolean;
	}
}

const scopes: Scope[] = [];
const SAVED = 'tsundoku.focus';

/**
 * The row each section was left from, which ← or → coming back lands
 * on. Keyed by the section's element and holding the row's, so a screen that
 * is gone takes its entries with it. Nothing clears it: a row the next series
 * replaced is refused by `rowLeftIn`, and each crossing writes its section's
 * row again.
 */
const sectionRows = new WeakMap<HTMLElement, HTMLElement>();

/**
 * The row ↓ left for a stop outside any section (a failed save's PUT BACK,
 * pinned over the column's foot), keyed by that stop, which ↑ from it goes
 * back to. The geometry cannot find the way back: a row the band covers is
 * not above the band, so ↑ would skip it for the row above, or another
 * column. ← → along the band's own cells carry it to the cell reached. As
 * with `sectionRows`, a stop that goes takes its entry with it, and a row
 * that can no longer take focus is refused.
 *
 * An entry is read only while `watched` holds that stop and that row: the
 * pad has stayed on the band's stops since ↓ left the row. Once focus lands
 * anywhere else the watch ends, and a stop reached again by Tab, a tap or
 * script takes the ordinary rule: the row may have scrolled far off since.
 * The next ↓ out of a section writes its stop's entry again.
 */
const outsideRows = new WeakMap<HTMLElement, HTMLElement>();

/**
 * The outside stop holding the pad that ↓ brought out of a section, and the
 * row it left, watched for the stop going from under the pad: PUT BACK and a
 * RETRY that stores take their band away, and focus falls to the body, with
 * no mark and the next arrow on the screen's start. Then the pad goes back to
 * the row. Set by ↓ out of a section and carried with the pad between outside
 * stops (any arrow: the lower band's PUT BACK still came from that row);
 * ended by focus landing anywhere else, or by the stop going. One at a time,
 * and the observer runs only while the pad is on such a stop. While it lasts,
 * ↑ from the stop goes back to the row (`outsideRows`).
 */
let watched: { stop: HTMLElement; row: HTMLElement; stopWatching: () => void } | null = null;

function watchOutside(stop: HTMLElement, row: HTMLElement): void {
	watched?.stopWatching();
	const gone = new MutationObserver(() => {
		if (stop.isConnected && !stop.closest('[inert]')) return;
		stopWatching();
		// The screen may place focus itself in the same turn: only a pad left
		// on nothing is put back, and never under a sheet.
		requestAnimationFrame(() => {
			const now = document.activeElement;
			const lost =
				!(now instanceof HTMLElement) || now === document.body || now === stop || !now.isConnected;
			if (!lost || isManagedScope(activeScope())) return;
			if (row.isConnected && isFocusable(row)) take(row);
		});
	});
	const elsewhere = (e: FocusEvent) => {
		if (e.target !== stop) stopWatching();
	};
	function stopWatching() {
		gone.disconnect();
		document.removeEventListener('focusin', elsewhere, true);
		if (watched?.stop === stop) watched = null;
	}
	gone.observe(document.body, {
		childList: true,
		subtree: true,
		attributes: true,
		attributeFilter: ['inert']
	});
	document.addEventListener('focusin', elsewhere, true);
	watched = { stop, row, stopWatching };
}

/** The scope taking keys right now: the innermost open sheet, else the page. */
function activeScope(): HTMLElement {
	pruneScopes();
	return scopes[scopes.length - 1]?.node ?? document.body;
}

function pruneScopes(): void {
	while (scopes.length > 0 && !scopes[scopes.length - 1].node.isConnected) scopes.pop();
}

/**
 * A dialog that takes the keys even inside a screen that opted out: a reader's
 * page menu sits over a page whose arrows turn pages, and the menu is the one
 * thing the pad must reach while it is open.
 */
function forcedScope(): boolean {
	pruneScopes();
	return scopes[scopes.length - 1]?.force ?? false;
}

function isManagedScope(node: HTMLElement): boolean {
	return node !== document.body;
}

/** Focus without moving the page: the scroll is done in one step after. */
function take(el: HTMLElement): void {
	el.focus({ preventScroll: true });
	reveal(el);
}

/**
 * Keep the focused thing on screen. `nearest` moves the least it can, which in
 * a uniform grid is a whole row; the TV's own header and focus line are the
 * layout's business.
 *
 * `nearest` counts a thing under a pinned bar as shown: the TV's KIND band
 * stays at the top of the screen, and going ↑ through the grid put each row
 * under it, focused and out of sight. So
 * after it, whatever a pinned bar still covers is made up.
 *
 * By the thing's own scrollers first, innermost out, and the page last:
 * the series screen's columns scroll themselves, so the page cannot move and a
 * row left under the bar or the list's sticky head stayed there. Each takes
 * what it can and the next one out takes the rest, as the browser's own
 * scroll chains.
 *
 * Inside a `position: fixed` box only the box's own scrollers move, and
 * `scrollIntoView` never runs: it scrolls every ancestor, the fixed box too,
 * overflow hidden or not. The text reader's CONTENTS, opened by a key, is
 * handed its row a frame after it opens, still under the screen's foot, and
 * `scrollIntoView` would scroll the reader's fixed root under the rising
 * sheet (113 px; on a TV, where the sheet comes from the right, 791 px
 * sideways). Those scrollers are measured by their own clip, not one cut to
 * the screen, since the box's entrance brings it on screen: cut, it is empty
 * while the sheet is below the screen, and a row below the list's view would
 * stay there. That drops `inline: 'nearest'` for a fixed box, and nothing
 * needs it: the only horizontal rows inside one are the readers' bars of
 * cells, and both fit a TV's 960 px, in either language.
 */
function reveal(el: HTMLElement): void {
	const height = window.visualViewport?.height ?? window.innerHeight;
	const width = window.visualViewport?.width ?? window.innerWidth;
	const r = el.getBoundingClientRect();
	const { scrollers, pageMoves } = scrollersAround(el);
	if (pageMoves && (r.top < 0 || r.left < 0 || r.bottom > height || r.right > width)) {
		el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
	}
	for (const scroller of scrollers) scrollToShow(el, scroller, height, pageMoves);
	if (pageMoves) scrollToShow(el, null, height);
}

/**
 * What can move `el` vertically, innermost first. Nothing outside a
 * `position: fixed` box moves what is in it, the page included: a sheet drawn
 * inside a column must not scroll that column.
 */
function scrollersAround(el: HTMLElement): { scrollers: HTMLElement[]; pageMoves: boolean } {
	const scrollers: HTMLElement[] = [];
	for (let n: HTMLElement | null = el; n && n !== document.body; n = n.parentElement) {
		const style = getComputedStyle(n);
		if (n !== el && (style.overflowY === 'auto' || style.overflowY === 'scroll')) scrollers.push(n);
		if (style.position === 'fixed') return { scrollers, pageMoves: false };
	}
	return { scrollers, pageMoves: true };
}

/**
 * Moves `scroller`, or the page, by whatever keeps `el` out of its clip and
 * from under a bar. The clip is cut to the screen unless `onScreen` is false,
 * for a scroller inside a fixed box (`reveal`).
 */
function scrollToShow(
	el: HTMLElement,
	scroller: HTMLElement | null,
	height: number,
	onScreen = true
): void {
	const now = el.getBoundingClientRect();
	const clip = scroller?.getBoundingClientRect();
	const clipTop = clip ? clip.top + (scroller as HTMLElement).clientTop : 0;
	const clipBottom = clip ? clipTop + (scroller as HTMLElement).clientHeight : height;
	const { top, bottom } = uncovered(
		el,
		now,
		height,
		onScreen ? Math.max(clipTop, 0) : clipTop,
		onScreen ? Math.min(clipBottom, height) : clipBottom
	);
	let by = 0;
	if (now.top < top) by = now.top - top;
	else if (now.bottom > bottom && now.height <= bottom - top) by = now.bottom - bottom;
	if (by !== 0) (scroller ?? window).scrollBy({ top: by, behavior: 'instant' });
}

/**
 * The band of the screen a pinned bar (sticky or fixed: the TV's KIND band,
 * a bottom bar) leaves `el` to be seen in, inside `from` and `to` (a scroller's
 * clip; the whole screen by default). A bar is found at the element's own top
 * and bottom edges, so one that doesn't cover it doesn't count.
 */
function uncovered(
	el: HTMLElement,
	r: DOMRect,
	height: number,
	from = 0,
	to = height
): { top: number; bottom: number } {
	const x = Math.min(Math.max(r.left + r.width / 2, 0), window.innerWidth - 1);
	// Bars stack: the library's focus line is pinned under its KIND band, so
	// each one found is looked under (or over) again.
	// A bar is a top bar or a bottom one by the half of the clip it sits in (a
	// sheet's sticky head is in its scroller's top half): a band pinned over the
	// foot that covers a row whole is found at the row's top edge too, and taken
	// for a top bar it would scroll the row further down under itself.
	const middle = (from + to) / 2;
	let top = from;
	for (let i = 0; i < 4; i++) {
		const bar = pinnedAt(el, x, Math.min(Math.max(r.top, top) + 1, height - 1));
		const box = bar?.getBoundingClientRect();
		const end = box && box.top + box.height / 2 < middle ? box.bottom : top;
		if (end <= top) break;
		top = end;
	}
	let bottom = to;
	for (let i = 0; i < 4; i++) {
		const bar = pinnedAt(el, x, Math.max(Math.min(r.bottom, bottom) - 1, 0));
		const box = bar?.getBoundingClientRect();
		const end = box && box.top + box.height / 2 >= middle ? box.top : bottom;
		if (end >= bottom) break;
		bottom = end;
	}
	return { top, bottom };
}

/** The pinned bar drawn over `el` at a point, if one is. */
function pinnedAt(el: HTMLElement, x: number, y: number): HTMLElement | null {
	const hit = document.elementFromPoint(x, y);
	if (!hit || el.contains(hit) || hit.contains(el)) return null;
	for (let n: Element | null = hit; n && n !== document.body; n = n.parentElement) {
		const position = getComputedStyle(n).position;
		if (position !== 'sticky' && position !== 'fixed') continue;
		if (n.contains(el)) return null;
		const bar = n.getBoundingClientRect();
		// A scrim or a sheet covers the screen, not an edge of it: not a bar.
		return bar.height < window.innerHeight / 2 ? (n as HTMLElement) : null;
	}
	return null;
}

/** Whether all of it is on screen, with no pinned bar over it. */
function inFullView(el: HTMLElement): boolean {
	const height = window.innerHeight;
	const r = el.getBoundingClientRect();
	if (r.width === 0 || r.top < 0 || r.left < 0 || r.bottom > height || r.right > window.innerWidth)
		return false;
	const { top, bottom } = uncovered(el, r, height);
	return r.top >= top && r.bottom <= bottom;
}

/**
 * Whether it sits in a bar pinned to the screen's edge (`TopBar`), so it is in
 * view however far the page is scrolled. Unlike `pinnedAt`, a box of any
 * height counts: the question is whether it moves with the page, not whether
 * it covers an edge or the whole screen.
 */
function inPinnedBar(el: HTMLElement): boolean {
	for (let n: Element | null = el; n && n !== document.body; n = n.parentElement) {
		const position = getComputedStyle(n).position;
		if (position === 'sticky' || position === 'fixed') return true;
	}
	return false;
}

/** Whether any part of it is on screen now. */
function inViewport(el: HTMLElement): boolean {
	const r = el.getBoundingClientRect();
	const height = window.innerHeight;
	const width = window.innerWidth;
	return r.bottom > 0 && r.right > 0 && r.top < height && r.left < width && r.width > 0;
}

/**
 * A scope's own start, where its markup cannot say `data-focus-start`: a
 * panel that hosts another screen's list (the text reader's CONTENTS hosts the
 * series' EntryList) names the row to land on. Selectors are tried in
 * order; the first that finds a stop wins, and none falls through to the
 * markup's own start.
 */
const declaredStarts = new WeakMap<HTMLElement, () => readonly string[]>();

/**
 * The start a scope declares, if any: the first of `selectors` that finds a
 * stop, else its `data-focus-start`. Shared by `startOf` and by `handOff`,
 * which judges a stop by its own rule (`usable`).
 */
function declaredStartIn(
	scope: HTMLElement,
	selectors: readonly string[],
	usable: (el: HTMLElement) => boolean
): HTMLElement | null {
	for (const selector of selectors) {
		const named = [...scope.querySelectorAll<HTMLElement>(selector)].find(usable);
		if (named) return named;
	}
	const declared = [...scope.querySelectorAll<HTMLElement>('[data-focus-start]')].filter(usable);
	// A screen can draw its start twice (the series' ▶ in the bar and in its
	// panel); the one on screen wins, or the first if neither is.
	return declared.find(inViewport) ?? declared[0] ?? null;
}

/**
 * Where the first arrow lands on a screen, or where a sheet puts focus when it
 * opens: the screen's declared start (`data-focus-start`), else the first stop
 * in the scope, else the top-left one on the page.
 */
function startOf(scope: HTMLElement): HTMLElement | null {
	const declared = declaredStartIn(scope, declaredStarts.get(scope)?.() ?? [], isFocusable);
	if (declared) return declared;

	const stops = focusablesIn(scope);
	if (stops.length === 0) return null;
	if (isManagedScope(scope)) return stops[0];

	// The page: top-left reads as "the beginning" on any of the screens, and a
	// screen whose start matters says so with data-focus-start.
	return stops.reduce((best, el) => {
		const a = rectOf(el);
		const b = rectOf(best);
		if (Math.abs(a.top - b.top) > 4) return a.top < b.top ? el : best;
		return a.left < b.left ? el : best;
	});
}

function move(el: HTMLElement): void {
	take(el);
}

/**
 * Focus put by a screen where an arrow would have put it: without moving the
 * page, then `reveal`, so it is drawn whole, clear of the pinned bars. For a
 * screen whose own change takes away what held the pad (SELECT ending removes
 * its header and bulk bar).
 */
export function placeFocus(el: HTMLElement): void {
	take(el);
}

/**
 * Where one arrow goes instead of the nearest thing that way. A control can
 * name it with `data-focus-up` (and the other three): the player's seek bar
 * sends ↑ back to the card it sits under, where the two buttons above
 * it are equally near and the geometry would pick STAY rather than PLAY NOW.
 * The value is a selector inside the scope; a selector that matches nothing
 * lets the geometry decide.
 */
function namedTarget(
	current: HTMLElement,
	direction: Direction,
	scope: HTMLElement
): HTMLElement | null {
	const host = current.closest<HTMLElement>(`[data-focus-${direction}]`);
	const selector = host?.getAttribute(`data-focus-${direction}`);
	if (!selector) return null;
	const found = [...scope.querySelectorAll<HTMLElement>(selector)].find(isFocusable);
	return found && found !== current ? found : null;
}

// ---- the remote's options: OK held, and MENU ---------------------------------

/**
 * A screen that is open inside the page but is not a focus scope (a reader's
 * chrome, the player's bar and its settings panel) says how BACK gets out of
 * it, in order. The step returns true when it took the key.
 */
export type BackStep = () => boolean;

const backSteps: BackStep[] = [];

export function registerBack(step: BackStep): () => void {
	backSteps.push(step);
	return () => {
		const at = backSteps.lastIndexOf(step);
		if (at !== -1) backSteps.splice(at, 1);
	};
}

/** The long-press sheet's pointer path, fired from a key: one event, one path. */
function openOptions(el: HTMLElement): boolean {
	const event = new MouseEvent('contextmenu', {
		bubbles: true,
		cancelable: true,
		view: window
	});
	// A handler that opened a sheet calls preventDefault, so this says whether
	// the thing had options at all.
	return !el.dispatchEvent(event);
}

let okTarget: HTMLElement | null = null;
let replaying = false;

const okPress = new OkPress(
	() => {
		// A thing with options opens its sheet; a plain button has none, so a
		// hold that no handler took is still the press it was.
		if (okTarget && !openOptions(okTarget)) okTarget.click();
	},
	() => {
		okTarget?.click();
	}
);

/** A text entry owns Enter (a search box, the go-to field). */
function inTextEntry(el: Element | null): boolean {
	return !!el?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])');
}

/**
 * Let the open sheet close itself: every panel in the app closes on Escape,
 * and some of them are not focus scopes (the reader's, the player's). Dispatching
 * it at the scope keeps one path, and the guard keeps it from coming back here.
 */
function sendEscape(node: HTMLElement): void {
	replaying = true;
	try {
		node.dispatchEvent(
			new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
		);
	} finally {
		replaying = false;
	}
}

/**
 * BACK climbs before the app has it: to
 * the KIND band's chosen cell from a library grid (its container names the
 * target: `data-back-climb`), else to the screen's own start, else nowhere,
 * and nothing took it: the app takes a history step, or, on the library or
 * with no earlier screen, asks for a second press before leaving.
 *
 * Only to a place out of sight: the climb is
 * the way back up a long screen. Where it would land is already in full view
 * (the series' ▶ CONTINUE above a short panel, the pinned KIND band's chosen
 * cell), BACK is not taken, and goes straight to the app (a history step, or
 * the second press it asks for) rather than cost a press to move focus. A start
 * in a bar that stays on screen (MOVE's ← in its `TopBar`) is in full view
 * from anywhere, so it counts as landed only while the page is at its top:
 * within `SCROLL_SLACK`, as ↑'s own test for the top allows. reveal()
 * scrolls by rect deltas, which are fractional, so the page can be left a
 * pixel from its top (Chromium reads a scroll to 0.5 back as 1). And since ↑
 * reaches such a start without moving the page, the pad can already be on it
 * with the page scrolled: BACK then takes the page to its top and keeps the
 * press, and the next BACK is the app's.
 */
function climb(): boolean {
	// Climbing is a remote's idea. On a keyboard, Escape belongs to whatever
	// listens for it (a tile's rating picker, the lookup panel): taking it for
	// a focus move would leave those open. A screen that reads its own keys
	// (the readers) has registered its own step and is not climbed either.
	if (!window.matchMedia(TV).matches) return false;
	const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
	if (!active || active === document.body || !isFocusable(active)) return false;
	if (active.closest('[data-focus-off]')) return false;

	const group = active.closest<HTMLElement>('[data-back-climb]');
	const selector = group?.dataset.backClimb;
	if (selector) {
		const to = [...document.querySelectorAll<HTMLElement>(selector)].find(isFocusable);
		if (to && to !== active && !inFullView(to)) {
			take(to);
			return true;
		}
	}

	const declared = [...document.querySelectorAll<HTMLElement>('[data-focus-start]')].filter(
		isFocusable
	);
	const start = declared.find(inViewport) ?? declared[0] ?? startOf(document.body);
	// A start in a pinned bar (TopBar) is in view from anywhere on the screen: it
	// says the screen is at its top only when the page is, within
	// `SCROLL_SLACK`, as ↑'s own test for the top allows. Both rules below
	// read these two, so they cannot drift apart.
	const pinned = !!start && inPinnedBar(start);
	const scrolled = window.scrollY > SCROLL_SLACK;
	const atTop = start && inFullView(start) && !(scrolled && pinned);
	if (start && start !== active && !atTop) {
		// The top of the screen, header and all, not just enough of it to show the start.
		window.scrollTo({ top: 0, behavior: 'instant' });
		take(start);
		return true;
	}
	// The pad already on that start with the page scrolled: ↑ reaches MOVE's ←
	// in its bar without moving the page. The screen is not at its top yet, so
	// BACK takes the page there and keeps the press; the next one is the app's.
	if (start && start === active && pinned && scrolled) {
		window.scrollTo({ top: 0, behavior: 'instant' });
		return true;
	}
	return false;
}

/**
 * BACK: the open sheet or panel first, then the climb, then nothing -- which
 * is the app's to take (`window.tsundokuBack`). Exported for that contract.
 */
export function back(): boolean {
	for (let i = backSteps.length - 1; i >= 0; i--) {
		if (backSteps[i]()) return true;
	}
	const scope = activeScope();
	if (isManagedScope(scope)) {
		sendEscape(scope);
		return true;
	}
	// A dialog that is not a scope closes on Escape itself (the new-shelf sheet,
	// a lightbox): BACK is not the climb's to take from it,
	// so it gets the Escape the sheet would have had.
	const dialog = [...document.querySelectorAll<HTMLElement>('dialog[open], [role="dialog"]')].find(
		isVisible
	);
	if (dialog) {
		sendEscape(dialog);
		return true;
	}
	return climb();
}

/**
 * Chromium's step for one arrow key (`kPixelsPerLineStep`), which is what the
 * browser scrolled by when the key was left to it.
 */
const LINE_STEP = 40;

/**
 * An arrow with nothing that way, on a TV: the step the browser would have
 * scrolled, but instant, as every scroll of the layer's is. The
 * browser's own keyboard scroll is animated, and `climb()`'s instant
 * `scrollTo(0)` does not stop it: BACK pressed while it was still moving put
 * the library at the top, and the animation's remaining distance was then
 * applied from there (33 px in one loaded run, 47 alone), so BACK from deep in
 * the grid landed off the top. Scrolled here, nothing is left moving. Only a
 * key no screen took (`stepWhenUntaken`): the player and the readers read some
 * arrows themselves without opting out.
 *
 * ↑ and ↓ only. ← and → stay the browser's: the climb is vertical, so no
 * sideways animation moves where it lands, and a reader's sideways scroller
 * snaps a whole page for a step (a strip moved a page under its chrome).
 *
 * The scroller is what the browser would scroll: the nearest ancestor of the
 * focused thing that scrolls vertically **and can still move that way**, else
 * the page. One at its end in the key's direction is passed over, as
 * Chromium's own arrow scroll chains to the next scroller out; so is one
 * with `overflow: hidden` or `visible`, which a key never scrolls, and one
 * with nothing to scroll. "At its end" allows `SCROLL_SLACK` (`canScroll`,
 * geometry.ts). The page at its own end scrolls nowhere, which is no error.
 * Taking the nearest scroller whether or not it could move would leave ↓ in a
 * list at its end inside a longer page doing nothing at all.
 *
 * A page a screen has locked is left alone too. `overflow: hidden` is
 * still a scroller a script can move, where Chromium's own arrow chain stops,
 * so the fallback below would scroll the image reader's strip under its lookup
 * panel, which locks the page with `html.style.overflow = 'hidden'` while it
 * or the page menu is open. `overflow: clip` is the same lock: on the
 * viewport Chromium computes it as `clip` and a script's `scrollBy` still
 * moves it, so it has to be checked beside `hidden`.
 */
function stepScroll(
	from: HTMLElement,
	direction: 'up' | 'down',
	section: HTMLElement | null
): void {
	let scroller: Element | null = scrollerFrom(from, direction, section);
	if (!scroller) {
		const viewport = viewportOverflowY();
		if (viewport === 'hidden' || viewport === 'clip') return;
		scroller = document.scrollingElement ?? document.documentElement;
	}
	scroller.scrollBy({ top: direction === 'up' ? -LINE_STEP : LINE_STEP, behavior: 'instant' });
}

/**
 * The nearest ancestor of `from` that scrolls vertically and can still move
 * `direction`. With a section, the walk ends at the section's own element,
 * which is often the scroller itself (the series screen's columns).
 */
function scrollerFrom(
	from: HTMLElement,
	direction: 'up' | 'down',
	section: HTMLElement | null
): HTMLElement | null {
	for (let n = from.parentElement; n && n !== document.body; n = n.parentElement) {
		const overflow = getComputedStyle(n).overflowY;
		if ((overflow === 'auto' || overflow === 'scroll') && canScroll(n, direction)) return n;
		if (n === section) return null;
	}
	return null;
}

/** What a scroller shows on screen, for `stepInSection`. */
function viewOf(scroller: HTMLElement): ScrollView {
	const r = scroller.getBoundingClientRect();
	return { top: Math.max(r.top, 0), bottom: Math.min(r.bottom, window.innerHeight) };
}

/**
 * The section around a stop, where sections apply: on a TV, and never under a
 * sheet, whose scope owns the keys whatever the sheet sits inside.
 */
function sectionOf(el: HTMLElement, scope: HTMLElement): HTMLElement | null {
	if (isManagedScope(scope) || !window.matchMedia(TV).matches) return null;
	return el.closest<HTMLElement>('[data-focus-section]');
}

/** The row this section was left from, if it can still take focus. */
function rowLeftIn(section: HTMLElement): HTMLElement | null {
	const row = sectionRows.get(section);
	return row && section.contains(row) && isFocusable(row) ? row : null;
}

/**
 * The viewport's own `overflow-y`, which is the one a key scrolls: the root
 * element's, except that CSS gives it to the first body child when the root
 * says `visible` (the root's `overflow` propagates to the viewport, and a
 * visible one hands that on). A screen locks one or the other, so both read
 * as the page's lock here. A lock is `hidden` or `clip`: Chromium
 * computes the latter as `clip`, and a script's `scrollBy` still moves it,
 * which is what makes it a lock worth checking for here.
 */
function viewportOverflowY(): string {
	const root = getComputedStyle(document.documentElement).overflowY;
	if (root !== 'visible') return root;
	return document.body ? getComputedStyle(document.body).overflowY : root;
}

/**
 * ↑ or ↓ with nothing that way, on a TV: scrolled once the key has been
 * through every listener and none took it. The screens read their keys on the
 * window too (`<svelte:window onkeydown>`: the readers, the player), added
 * after the layer was installed, so a listener the layer installed up front
 * would run before theirs. This one is added while the key is being
 * dispatched, which puts it after every window listener there is, and is
 * bound to that one key: one left behind by a key a screen stopped removes
 * itself on the next, doing nothing.
 */
function stepWhenUntaken(
	e: KeyboardEvent,
	from: HTMLElement,
	direction: 'up' | 'down',
	section: HTMLElement | null = null
): void {
	const after = (ev: KeyboardEvent) => {
		window.removeEventListener('keydown', after);
		if (ev !== e || ev.defaultPrevented) return;
		ev.preventDefault();
		stepScroll(from, direction, section);
	};
	window.addEventListener('keydown', after);
}

function trapTab(e: KeyboardEvent, scope: HTMLElement): void {
	const stops = focusablesIn(scope);
	if (stops.length === 0) return;
	const current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
	const at = current ? stops.indexOf(current) : -1;
	const next =
		at === -1 ? stops[0] : stops[(at + (e.shiftKey ? stops.length - 1 : 1)) % stops.length];
	e.preventDefault();
	e.stopPropagation();
	move(next);
}

function handleKeydown(e: KeyboardEvent): void {
	if (e.defaultPrevented || e.isComposing || replaying) return;
	if (browserOwns(e)) return;

	const target = e.target instanceof Element ? e.target : null;

	// BACK is the whole app's, even inside a screen that reads the other keys
	// itself: closing its panel is how a reader or the player gets out. A text
	// entry keeps Escape (a search field, the go-to row).
	if (isBackKey(e.key) && !inTextEntry(document.activeElement)) {
		if (back()) {
			e.preventDefault();
			e.stopPropagation();
		} else if (e.key !== 'Escape') {
			// The browser's own back button: it means the screen is left.
			e.preventDefault();
			window.history.back();
		}
		return;
	}

	// ▶❚❚ on a remote resumes the focused CONTINUE card there and then, without
	// the series screen. Everywhere else the key is
	// the player's own.
	if (e.key === 'MediaPlayPause') {
		const el = document.activeElement instanceof HTMLElement ? document.activeElement : null;
		const card = el?.closest<HTMLElement>('[data-focus-id^="continue-"]');
		if (card) {
			e.preventDefault();
			e.stopPropagation();
			card.click();
		}
		return;
	}

	// A screen that reads its own keys (the readers, the player while its
	// controls are hidden) keeps them, sheets included -- unless the sheet is a
	// dialog that forced the pad in (a reader's page menu).
	if (target?.closest('[data-focus-off]') && !forcedScope()) return;

	const scope = activeScope();

	if (isOkKey(e.key)) {
		// With a sheet open, the screen under the scrim takes no keys: OK on it
		// moves focus into the sheet instead.
		if (isManagedScope(scope)) {
			const current = document.activeElement;
			if (!(current instanceof Node) || !scope.contains(current)) {
				const first = startOf(scope);
				if (first) {
					e.preventDefault();
					e.stopPropagation();
					move(first);
				}
				return;
			}
		}
		const el = document.activeElement;
		if (!(el instanceof HTMLElement) || el === document.body) return;
		if (inTextEntry(el)) return;
		e.preventDefault();
		e.stopPropagation();
		// Held: a repeat, flagged or not (OkPress.down says why).
		if (e.repeat || okPress.armed) return;
		okTarget = el;
		okPress.down(false);
		return;
	}

	if (isOptionsKey(e.key)) {
		const el = document.activeElement;
		if (!(el instanceof HTMLElement) || el === document.body) return;
		e.preventDefault();
		e.stopPropagation();
		openOptions(el);
		return;
	}

	if (e.key === 'Tab') {
		if (isManagedScope(scope)) trapTab(e, scope);
		return;
	}

	// Space under a scrim is the same press as OK: it moves into the sheet
	// rather than acting on the screen behind it.
	if (e.key === ' ' && isManagedScope(scope)) {
		const current = document.activeElement;
		if (!(current instanceof Node) || !scope.contains(current)) {
			const first = startOf(scope);
			if (first) {
				e.preventDefault();
				e.stopPropagation();
				move(first);
			}
			return;
		}
	}

	// h j k l are the arrows too, where they are nobody else's: not typed into
	// a text entry, and not a letter the screen says it reads itself.
	const letter = letterDirection(e.key);
	const direction = directionOf(e.key) ?? letter;

	if (!direction) return;

	if (letter && keepsLetter(e.key, target, document.activeElement)) return;

	// A slider keeps h and l as it keeps ← →, and does nothing with them; a
	// letter is never turned into an arrow for it.
	if (target && keepsArrow(target, direction)) return;

	const current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
	if (!current || current === document.body || !isFocusable(current) || !scope.contains(current)) {
		// Nothing focused yet: the first arrow puts focus on the screen's start
		// and does not also move it.
		const start = startOf(scope);
		if (start) {
			e.preventDefault();
			e.stopPropagation();
			move(start);
		}
		return;
	}

	const named = namedTarget(current, direction, scope);
	if (named) {
		e.preventDefault();
		e.stopPropagation();
		move(named);
		return;
	}

	const candidates = focusablesIn(scope).filter((el) => el !== current);
	const section = sectionOf(current, scope);

	if (section && (direction === 'up' || direction === 'down')) {
		const scroller = scrollerFrom(current, direction, section);
		const step = stepInSection(
			rectOf(current),
			direction,
			section,
			candidates.map((el) => ({
				rect: rectOf(el),
				value: el,
				section: el.closest('[data-focus-section]')
			})),
			scroller && viewOf(scroller),
			rectOf(section)
		);
		if (step.kind === 'scroll') {
			stepWhenUntaken(e, current, direction, section);
			return;
		}
		e.preventDefault();
		e.stopPropagation();
		if (step.kind === 'move') {
			move(step.value);
			if (direction === 'down' && !step.value.closest('[data-focus-section]')) {
				outsideRows.set(step.value, current);
				watchOutside(step.value, current);
			}
		}
		return;
	}

	// ↑ from a stop ↓ reached out of a section: back to the row it left, while
	// the pad has not been anywhere but the band's stops since.
	const kept = section ? undefined : outsideRows.get(current);
	const left = kept && watched?.stop === current && watched.row === kept ? kept : undefined;
	if (left && direction === 'up' && left.isConnected && isFocusable(left)) {
		e.preventDefault();
		e.stopPropagation();
		move(left);
		return;
	}

	let next = nextInDirection(
		rectOf(current),
		direction,
		candidates.map((el) => ({ rect: rectOf(el), value: el }))
	);

	// Along the band's cells, the way back up goes with the pad.
	if (
		left &&
		next &&
		(direction === 'left' || direction === 'right') &&
		!next.closest('[data-focus-section]')
	)
		outsideRows.set(next, left);

	// The pad moving along outside stops is still the pad that left that row.
	const cameFrom = watched?.stop === current ? watched.row : undefined;

	// ← or → across sections: back to the row left, if the way back is this one.
	if (next && section) {
		const to = next.closest<HTMLElement>('[data-focus-section]');
		if (to !== section) {
			sectionRows.set(section, current);
			if (to) next = rowLeftIn(to) ?? next;
		}
	}

	// Nothing that way: a desktop keyboard still scrolls prose (HELP, a
	// series' ABOUT) past the last stop, by the browser's own scroll. A TV's
	// ↑ ↓ scroll too, but by the layer, instantly (`stepScroll`). In a sheet
	// the key stays inside, as the scope promises.
	if (!next) {
		if (isManagedScope(scope)) {
			e.preventDefault();
			e.stopPropagation();
		} else if (
			!letter &&
			(direction === 'up' || direction === 'down') &&
			window.matchMedia(TV).matches
		) {
			// Not taken here: a screen may read this arrow itself (the player
			// with SKIP up, a reader's chrome), so the step waits until the key
			// has been through every listener. Not for j or k at all: those
			// screens guard only the arrows, and an untaken j would scroll a
			// reader's strip under its chrome. Inside a section (above) the
			// letters scroll as the arrows do.
			stepWhenUntaken(e, current, direction);
		}
		return;
	}

	e.preventDefault();
	e.stopPropagation();
	move(next);
	if (cameFrom && !next.closest('[data-focus-section]')) watchOutside(next, cameFrom);
}

/**
 * How the reader last moved: a key or a pointer. Focus is carried across a
 * back only for the keyboard (a remote, a desktop keyboard). On a tablet a tap
 * also focuses the tile it pressed, and putting that back would scroll the
 * page against NAVIGATION.md's own restore.
 */
let lastInput: 'key' | 'pointer' = 'pointer';
function noteKey(): void {
	lastInput = 'key';
}
function notePointer(): void {
	lastInput = 'pointer';
}

/**
 * Install the listener. Returns the uninstaller, which the root layout's
 * onMount hands back.
 */
export function installFocusLayer(): () => void {
	if (typeof window === 'undefined') return () => undefined;

	const keydown = (e: KeyboardEvent) => {
		noteKey();
		handleKeydown(e);
	};

	// The release is what clicks: OK held must not click on its way up (keys.ts).
	const keyup = (e: KeyboardEvent) => {
		if (!isOkKey(e.key) || !okTarget) return;
		e.preventDefault();
		e.stopPropagation();
		const target = okTarget;
		if (target !== document.activeElement && target.isConnected) {
			// Focus moved while it was held: the hold opened something else's
			// sheet, so there is nothing left to press.
			okTarget = null;
			okPress.cancel();
			return;
		}
		// `up` clicks through okTarget, so it is cleared after, not before.
		okPress.up();
		okTarget = null;
	};

	const blur = () => {
		okTarget = null;
		okPress.cancel();
	};

	window.addEventListener('keydown', keydown, true);
	window.addEventListener('keyup', keyup, true);
	window.addEventListener('pointerdown', notePointer, true);
	window.addEventListener('blur', blur);
	// A WebView hands BACK to the app, not the page (doc/TV.md).
	window.tsundokuBack = back;
	return () => {
		window.removeEventListener('keydown', keydown, true);
		window.removeEventListener('keyup', keyup, true);
		window.removeEventListener('pointerdown', notePointer, true);
		window.removeEventListener('blur', blur);
		delete window.tsundokuBack;
	};
}

/**
 * A sheet inside an opted-out screen (the player's PLAYBACK and KEYS, a
 * reader's READING) is not a scope: the screen reads its own keys there. But
 * opened from the keyboard on a computer it must still be where focus goes,
 * or Tab walks the whole bar before it reaches the sheet, and closing it drops
 * focus to the page. So, only when the last input was a key: one frame after it
 * opens, a sheet that has not placed focus itself (the clip's NOTE focuses its
 * field as it mounts) gets it on its declared start, as a scope would (`start`,
 * then `data-focus-start`), else on its first control, and shown there; and
 * focus goes back to what opened it when it starts to leave, if focus was lost
 * (in the sheet or on the page) rather than placed by the screen. A pointer's sheet is left where
 * it opened, and a TV's (whose screens place their own focus) is left alone.
 * The one key taken is Tab, off a TV, while the sheet is open however it was
 * opened: it walks the sheet's controls and wraps, Shift+Tab backwards, so it
 * never reaches the page behind the scrim.
 *
 * `start` is read once, in that frame: the frame is the only time it is used,
 * so a later change to it has nothing to follow.
 */
function handOff(node: HTMLElement, start: readonly string[]): { destroy(): void; update(): void } {
	if (window.matchMedia(TV).matches) return { destroy: () => undefined, update: () => undefined };
	const usable = (el: HTMLElement) =>
		el.matches(FOCUSABLE) && el.getClientRects().length > 0 && !el.closest('[inert], [hidden]');
	// Tab stays inside the sheet while it is open, however it was opened: the
	// screen under the scrim reads its own keys, so nothing else holds Tab, and
	// past the sheet's last control it would go to the page behind.
	const holdTab = (e: KeyboardEvent) => {
		if (e.key !== 'Tab' || e.defaultPrevented || node.inert) return;
		const stops = [...node.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(usable);
		if (stops.length === 0) return;
		const current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
		const at = current ? stops.indexOf(current) : -1;
		const next =
			at === -1 ? stops[0] : stops[(at + (e.shiftKey ? stops.length - 1 : 1)) % stops.length];
		e.preventDefault();
		e.stopPropagation();
		take(next);
	};
	node.addEventListener('keydown', holdTab);
	const unhold = () => node.removeEventListener('keydown', holdTab);
	// Focus is handed over only after a key: a tap opens the sheet where it is.
	if (lastInput !== 'key') return { destroy: unhold, update: () => undefined };
	const opener =
		document.activeElement instanceof HTMLElement &&
		document.activeElement !== document.body &&
		!node.contains(document.activeElement)
			? document.activeElement
			: null;
	const frame = requestAnimationFrame(() => {
		if (!node.isConnected || node.inert) return;
		// The sheet put focus where it wants it (a field to type in): leave it.
		if (node.contains(document.activeElement)) return;
		const first =
			declaredStartIn(node, start, usable) ??
			[...node.querySelectorAll<HTMLElement>(FOCUSABLE)].find(usable);
		// Shown, as a scope's start is (`take`): a list that scrolled itself to
		// another row as it mounted (CONTENTS opens on the series' current
		// chapter, not on the one in the reader) left it out of view.
		if (first) take(first);
	});
	let done = false;
	const giveBack = () => {
		if (done) return;
		done = true;
		cancelAnimationFrame(frame);
		const now = document.activeElement;
		const lost = !(now instanceof HTMLElement) || now === document.body || node.contains(now);
		if (lost && opener?.isConnected) opener.focus({ preventScroll: true });
	};
	const leaving = new MutationObserver(() => {
		if (node.inert) giveBack();
	});
	leaving.observe(node, { attributes: true, attributeFilter: ['inert'] });
	return {
		update: () => undefined,
		destroy() {
			unhold();
			leaving.disconnect();
			giveBack();
		}
	};
}

/**
 * A sheet's scope: `use:focusScope`. It traps Tab and the arrows, starts on
 * its first row (or the first of \`start\`'s selectors that finds one), and puts focus back where it was when it closes. A sheet
 * inside an opted-out screen (a reader's READING panel) is no scope: that
 * screen owns its keys, and the sheet only gets focus handed to it after a key
 * (`handOff`), unless it says `force` -- a dialog the pad has to reach even
 * over a page that reads its own arrows.
 *
 * It closes when it starts to leave, not when it is gone. A sheet with
 * `out:leave` stays in the page for its exit, and Svelte makes it `inert` the
 * moment it starts: from then on it takes nothing, so it must not keep the
 * keys, and the screen under it may already have placed focus (the text
 * reader puts the pad on its scrubber). So focus goes back only if it was lost,
 * never over a place the screen chose. A sheet opened again before it was gone
 * is the same element, its exit called off: it becomes the scope again.
 */
export function focusScope(
	node: HTMLElement,
	options: { force?: boolean; start?: readonly string[] } = {}
): { destroy(): void; update(next: { force?: boolean; start?: readonly string[] }): void } {
	if (!options.force && node.closest('[data-focus-off]')) return handOff(node, options.start ?? []);
	let start = options.start ?? [];
	declaredStarts.set(node, () => start);

	const opener = () =>
		document.activeElement instanceof HTMLElement &&
		document.activeElement !== document.body &&
		!node.contains(document.activeElement)
			? document.activeElement
			: null;
	const entry: Scope = { node, restoreTo: opener(), force: !!options.force };
	let frame = 0;

	const open = () => {
		scopes.push(entry);
		// The rows exist by the time this runs, but the browser has not laid
		// them out in the same task: focus on the next frame so a rect is real.
		frame = requestAnimationFrame(() => {
			if (!scopes.includes(entry)) return;
			const first = startOf(node);
			if (first) take(first);
		});
	};

	const close = () => {
		cancelAnimationFrame(frame);
		const at = scopes.indexOf(entry);
		if (at === -1) return;
		scopes.splice(at, 1);
		const now = document.activeElement;
		const lost = !(now instanceof HTMLElement) || now === document.body || node.contains(now);
		if (!lost) return;
		const back = entry.restoreTo;
		if (back && back.isConnected && isVisible(back)) take(back);
		else if (isManagedScope(activeScope())) {
			const first = startOf(activeScope());
			if (first) take(first);
		}
	};

	// `inert` is set and cleared by Svelte's transitions as the property, which
	// the browser reflects as the attribute.
	const leaving = new MutationObserver(() => {
		if (node.inert) close();
		else if (node.isConnected && !scopes.includes(entry)) {
			// Opened again before it was gone, maybe from another control (MORE
			// after the library bar's server cell): focus goes back to what
			// opened it this time, not the first time.
			entry.restoreTo = opener() ?? entry.restoreTo;
			open();
		}
	});
	leaving.observe(node, { attributes: true, attributeFilter: ['inert'] });
	open();

	return {
		update(next) {
			start = next.start ?? [];
		},
		destroy() {
			leaving.disconnect();
			close();
			declaredStarts.delete(node);
		}
	};
}

// ---- focus across history ----------------------------------------------------

function load(): Record<string, string> {
	try {
		return JSON.parse(sessionStorage.getItem(SAVED) ?? '{}') as Record<string, string>;
	} catch {
		return {};
	}
}

function store(map: Record<string, string>): void {
	try {
		sessionStorage.setItem(SAVED, JSON.stringify(map));
	} catch {
		// Private mode or full: focus then simply is not restored.
	}
}

function keyOf(pathname: string, search: string): string {
	return pathname + search;
}

/**
 * Note the focused thing's name before the screen is left, so a return to this
 * URL can put focus back on it. Called from the root layout's beforeNavigate
 * with the URL the screen belongs to (on a popstate the browser has already
 * changed `location`, while the DOM is still the screen being left) and where
 * the navigation goes.
 */
export function saveFocus(url: URL | null, next: { url: URL; type: string }): void {
	const target = url ?? new URL(location.href);
	// A restore still waiting on its list ends with the screen. A navigation
	// to the same path stays on it: the catalog's next page is a `goto` with
	// `replaceState`, and the tile the restore waits for may be on that page.
	if (next.type === 'popstate' || next.url.pathname !== target.pathname) endRestore?.();
	const map = load();
	const key = keyOf(target.pathname, target.search);
	if (lastInput !== 'key') {
		// Left by touch or mouse: forget an older keyboard visit's tile, so a
		// back doesn't put focus somewhere the reader never was.
		if (key in map) {
			delete map[key];
			store(map);
		}
		return;
	}
	const active = document.activeElement;
	const host = active instanceof Element ? active.closest<HTMLElement>('[data-focus-id]') : null;
	const id = host?.dataset.focusId;
	if (!id || !isVisible(host)) {
		// Left by a key from something with no id (a tab, FILTER, the body):
		// forget an older visit's id too, or the back puts focus on a tile the
		// reader left long before, not on what they left from now.
		if (key in map) {
			delete map[key];
			store(map);
		}
		return;
	}
	map[key] = id;
	store(map);
}

/**
 * Put focus back on the thing this URL was left from (doc/NAVIGATION.md's back
 * paths). The grid arrives a page at a time after the screen does, and a page
 * that arrives can redraw the tiles under it, so the element is put back for a
 * short while rather than once; the reader's first key or tap ends it.
 *
 * It is waited for as long as a list can take to answer: a catalog's way back
 * asks the source again once the server's fifteen minutes of keeping have
 * gone, and a slow site answers in seconds. The ceiling is the engine's own
 * limit on a list (`client.ts`, 60 s), past which the answer is a failure and
 * no tile will come. Once found, it is held for HOLD_FRAMES while the page can
 * still redraw it.
 */
const STOPS = ['keydown', 'pointerdown', 'wheel', 'touchstart'] as const;
const WAIT_MS = 60_000;
const HOLD_FRAMES = 180;
/**
 * The restore still running, if one is: one at a time. A newer trip back
 * (another restoreFocus) or leaving the screen (saveFocus, run on every
 * navigation: a step through history, or a path of its own) ends it. The TV's
 * BACK comes in as `tsundokuBack()` and the browser's own back as a popstate,
 * neither a key the restore listens for, so without this a restore waiting on
 * a slow list outlived them and took focus on the next screen, where the same
 * `result-<id>` can stand. A navigation that keeps the path keeps the screen,
 * and the restore with it: what a person starts there begins with a key or a
 * pointer, which end it anyway, and the one that comes with no press is the
 * catalog asking for its next page, which can be the page the tile is on.
 */
let endRestore: (() => void) | null = null;

export function restoreFocus(pathname: string, search: string): void {
	endRestore?.();
	const id = load()[keyOf(pathname, search)];
	if (!id) return;

	let frame = 0;
	let held = 0;
	let done = false;
	const since = performance.now();

	const stop = () => {
		done = true;
		cancelAnimationFrame(frame);
		for (const type of STOPS) window.removeEventListener(type, stop, true);
		if (endRestore === stop) endRestore = null;
	};
	endRestore = stop;
	const tick = () => {
		if (done) return;
		const found = [
			...document.querySelectorAll<HTMLElement>(`[data-focus-id="${CSS.escape(id)}"]`)
		].find(isVisible);
		if (found ? ++held > HOLD_FRAMES : performance.now() - since > WAIT_MS) return stop();
		if (found && document.activeElement !== found) take(found);
		frame = requestAnimationFrame(tick);
	};

	// Anything the reader does ends it, a wheel or a finger's scroll included:
	// otherwise each frame's reveal() pulls the page back to the tile.
	for (const type of STOPS) window.addEventListener(type, stop, { capture: true, passive: true });
	frame = requestAnimationFrame(tick);
}
