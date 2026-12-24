import type { Attachment } from 'svelte/attachments';

/** Where a panel's column sits, and what holds the window's foot. */
export type RoomInput = {
	/** The column's top and end, as `getBoundingClientRect` reads them. */
	top: number;
	bottom: number;
	/** The panel's sticky `top`: it never starts above it. */
	stays: number;
	innerHeight: number;
	/** A failed save's stack at the window's foot (`--save-band-h`), 0 with none. */
	band: number;
};

/**
 * The panel's room: from where it starts to whichever ends first, its column
 * or the window above a failed save's stack, and never below 0. A column that
 * ends above the window already ends above the stack (the page keeps the
 * stack's room under it), so the band is taken off the window's end only,
 * never off the column's as well.
 */
export function roomOf({ top, bottom, stays, innerHeight, band }: RoomInput): number {
	return Math.max(Math.min(bottom, innerHeight - band) - Math.max(top, stays), 0);
}

/** The stack's height, as `SaveBand` writes it on the root; '' when no band is up. */
const bandHeight = () =>
	parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--save-band-h')) || 0;

/**
 * Keeps a panel that stands beside a scrolling column inside the window.
 *
 * The panel is sticky, so it starts under the page's header until the page
 * scrolls and where it sticks (its `top`) after. A height of the whole window is then
 * too tall by whatever is above it, and what falls off is the panel's foot,
 * which is where its buttons are. CSS can't ask where an element sits, so this
 * writes the room it has, between its column's top and its column's end or the
 * window's above a failed save's stack, as `--panel-room`.
 *
 * The stylesheet decides where the panel uses it; a phone's panel is the
 * whole screen and doesn't.
 */
export const panelFit: Attachment<HTMLElement> = (panel) => {
	const column = panel.parentElement!;
	const root = document.documentElement;
	let band = bandHeight();

	const write = () => {
		const { top, bottom } = column.getBoundingClientRect();
		const stays = parseFloat(getComputedStyle(panel).top) || 0;
		band = bandHeight();
		const room = roomOf({ top, bottom, stays, innerHeight: window.innerHeight, band });
		panel.style.setProperty('--panel-room', `${room}px`);
	};
	// The panel itself can be what makes its column tall, so a new window size
	// is measured with the panel out of the way.
	const measure = () => {
		panel.style.setProperty('--panel-room', '0px');
		write();
	};

	// A band coming, going or growing moves the window's end, and the page's
	// own room under its column with it, and neither is a scroll or a resize.
	// `SaveBand` writes the variable on the root's style and removes it when
	// the stack goes; the root's style changes for other reasons too (a
	// sheet's scroll lock writes `overflow` there), so only a new height is
	// measured again.
	const heard = new MutationObserver(() => {
		if (bandHeight() !== band) measure();
	});
	heard.observe(root, { attributes: true, attributeFilter: ['style'] });

	measure();
	window.addEventListener('scroll', write, { passive: true });
	window.addEventListener('resize', measure);
	return () => {
		heard.disconnect();
		window.removeEventListener('scroll', write);
		window.removeEventListener('resize', measure);
	};
};
