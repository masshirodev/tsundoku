/**
 * What the remote's keys mean, as pure decisions (doc/TV.md, "The remote").
 * The layer in layer.ts wires these to the DOM; the timing and the state of a
 * held OK are here so a spec can pin them without a browser.
 *
 * A remote sends: the D-pad as the four arrows, OK as Enter, BACK as a history
 * back or Escape, often MENU as the ContextMenu key, and the media keys.
 */

import type { Direction } from './geometry';

/** The hold the pointer's long press has always used (src/lib/actions/longpress.ts). */
export const HOLD_MS = 450;

/**
 * BACK in the page: Escape for a keyboard, and the two names browsers give the
 * back button's own key. A WebView hands BACK to the app rather than the page,
 * which is why `window.tsundokuBack()` exists (the app's contract).
 */
export function isBackKey(key: string): boolean {
	return key === 'Escape' || key === 'BrowserBack' || key === 'GoBack';
}

/** MENU: the focused thing's options, at once, where the remote has the key. */
export function isOptionsKey(key: string): boolean {
	return key === 'ContextMenu';
}

/** OK. The D-pad's centre arrives as Enter, and so does a keyboard's. */
export function isOkKey(key: string): boolean {
	return key === 'Enter';
}

/**
 * OK, pressed or held. A short press is the click its release would have made;
 * a hold past `ms` is the focused thing's options instead. A held key repeats,
 * and neither a repeat nor the release after a hold may press or open again.
 *
 * The layer calls `down` on keydown and `up` on keyup; `cancel` on a blur.
 */
export class OkPress {
	#timer: ReturnType<typeof setTimeout> | undefined;
	#armed = false;
	#fired = false;

	constructor(
		private readonly hold: () => void,
		private readonly press: () => void,
		private readonly ms = HOLD_MS
	) {}

	/** Whether OK is down now: pressed, and not yet released or cancelled. */
	get armed(): boolean {
		return this.#armed;
	}

	/**
	 * Whether the key event is the layer's. False: leave it to the page.
	 *
	 * A keydown while OK is already down is a repeat, whatever its `repeat`
	 * says: Android TV's WebView sends a held D-pad centre as a stream of
	 * keydowns, and restarting the hold on each one means it never fires (on a
	 * real TV; MENU, one key, works).
	 */
	down(repeat: boolean): boolean {
		if (repeat || this.#armed) return this.#armed;
		this.#armed = true;
		this.#fired = false;
		clearTimeout(this.#timer);
		this.#timer = setTimeout(() => {
			this.#fired = true;
			this.hold();
		}, this.ms);
		return true;
	}

	/** The release: a click only when the hold never fired. */
	up(): void {
		if (!this.#armed) return;
		this.#armed = false;
		clearTimeout(this.#timer);
		const fired = this.#fired;
		this.#fired = false;
		if (!fired) this.press();
	}

	/** Nothing is pressed: the screen changed under it. */
	cancel(): void {
		this.#armed = false;
		this.#fired = false;
		clearTimeout(this.#timer);
	}
}

/**
 * What a slider, or a control that says it adjusts, is to the arrows: the
 * nearest one around the focused thing (`dom.ts`, `keepsArrow`, reads it off
 * the element).
 */
export type SliderShape = {
	/** `data-focus-adjust`'s value: null without the attribute, '' or a word with it. */
	adjust: string | null;
	/** `role="slider"`. */
	slider: boolean;
	/** A native `<input type="range">`. */
	range: boolean;
	/** `aria-orientation`, null when not said (a slider is horizontal by default). */
	orientation: string | null;
};

/**
 * Whether the thing keeps this arrow for its own value rather than letting the
 * pad move on (doc/FOCUS.md, "Within it").
 *
 * - A slider (`role="slider"`, or a native range) keeps the two arrows along
 *   its axis and lets the other two leave, with no attribute: ← → on a
 *   horizontal one, ↑ ↓ on one that says `aria-orientation="vertical"`. A
 *   remote has no other keys for the value, and no other way out of a row.
 * - `data-focus-adjust` says the same of anything else (the TV's rating, a
 *   ruled row of buttons): ← → are its own, ↑ ↓ leave. On a slider it
 *   wins over the slider's axis.
 * - `data-focus-adjust="none"` is the way out: a slider that must not
 *   adjust under the pad (its value moved some other way) lets all four go.
 */
export function sliderKeeps(shape: SliderShape, direction: Direction): boolean {
	if (shape.adjust === 'none') return false;
	const across = direction === 'left' || direction === 'right';
	if (shape.adjust !== null) return across;
	if (!shape.slider && !shape.range) return false;
	return shape.orientation === 'vertical' ? !across : across;
}

/** A slider, a native range, or a thing that says it adjusts (or that it doesn't). */
export const adjusts = (s: SliderShape) => s.adjust !== null || s.slider || s.range;

/**
 * The same, from the focused thing outward (itself first, then each parent):
 * the nearest that adjusts decides, so a slider inside an adjusting row is its
 * own slider. Null when none does, and the text entries' rules apply.
 */
export function arrowKept(chain: readonly SliderShape[], direction: Direction): boolean | null {
	const owner = chain.find(adjusts);
	return owner ? sliderKeeps(owner, direction) : null;
}

// ---- h j k l -----------------------------------------------------------------

/**
 * A key held with Alt, Ctrl or Meta is the browser's or the system's, never
 * the layer's: Ctrl+L is the address bar, Ctrl+H the history, Ctrl+K the
 * search, Alt+← a history step. Shift is not in it: Shift+Tab is the layer's,
 * and Shift+H is simply `H`, which no rule here reads.
 */
export function browserOwns(mods: {
	altKey: boolean;
	ctrlKey: boolean;
	metaKey: boolean;
}): boolean {
	return mods.altKey || mods.ctrlKey || mods.metaKey;
}

const LETTERS: Readonly<Record<string, Direction>> = {
	h: 'left',
	j: 'down',
	k: 'up',
	l: 'right'
};

/**
 * A keyboard's h j k l as ← ↓ ↑ → (doc/FOCUS.md, "h j k l"). Lower case only:
 * Shift (or Caps Lock) gives `H`, which stays free for a screen to read. The
 * key's value is read, not its position (`e.key`, never `e.code`), so on a
 * Dvorak or AZERTY layout it is the key labelled h that goes left.
 *
 * Kept apart from `directionOf` on purpose: a letter has rules of its own (a
 * text entry types it, a screen can keep it), so the layer must know which
 * one it got.
 */
export function letterDirection(key: string): Direction | null {
	return LETTERS[key] ?? null;
}

/** What a text entry is to a letter: read off the element by `dom.ts`. */
export type EntryShape = {
	/** The tag name, upper case as the DOM gives it. */
	tag: string;
	/** An `<input>`'s `type`, lower case; '' for anything else. */
	type: string;
	/** `isContentEditable`. */
	editable: boolean;
};

/**
 * The input types that take no typed text, so a letter on one is a move: a
 * box to tick, a button, a range (whose arrows are its own, and whose letters
 * mean nothing to it), a colour or a file picker.
 */
const NO_TEXT = new Set([
	'checkbox',
	'radio',
	'range',
	'button',
	'submit',
	'reset',
	'image',
	'color',
	'file'
]);

/**
 * Whether a letter typed here is text, not a move. A textarea, a
 * contenteditable and a `<select>` (its type-ahead) keep every letter, and so
 * does an input of any type that takes text, including one the list above
 * does not know: a type a browser adds later types its letters rather than
 * losing them to the layer.
 */
export function entryKeepsLetters(shape: EntryShape): boolean {
	if (shape.editable) return true;
	if (shape.tag === 'TEXTAREA' || shape.tag === 'SELECT') return true;
	if (shape.tag !== 'INPUT') return false;
	return !NO_TEXT.has(shape.type);
}

/**
 * `data-focus-keeps`' value as a set of letters: the screen reads these keys
 * itself, and the layer leaves them (the image reader's H). Space-separated,
 * any case (`"h n l"`); an empty value keeps nothing.
 */
export function keptLetters(value: string | null): ReadonlySet<string> {
	if (!value) return new Set();
	return new Set(
		value
			.toLowerCase()
			.split(/\s+/)
			.filter((s) => s.length > 0)
	);
}
