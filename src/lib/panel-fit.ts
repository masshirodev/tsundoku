import type { Attachment } from 'svelte/attachments';

/**
 * Keeps a panel that stands beside a scrolling column inside the window.
 *
 * The panel is sticky, so it starts under the page's header until the page
 * scrolls and where it sticks (its `top`) after. A height of the whole window is then
 * too tall by whatever is above it, and what falls off is the panel's foot,
 * which is where its buttons are. CSS can't ask where an element sits, so this
 * writes the room it has, between its column's top and its column's end or the
 * window's, as `--panel-room`.
 *
 * The stylesheet decides where the panel uses it; a phone's panel is the
 * whole screen and doesn't.
 */
export const panelFit: Attachment<HTMLElement> = (panel) => {
	const column = panel.parentElement!;

	const write = () => {
		const { top, bottom } = column.getBoundingClientRect();
		const stays = parseFloat(getComputedStyle(panel).top) || 0;
		const room = Math.min(bottom, window.innerHeight) - Math.max(top, stays);
		panel.style.setProperty('--panel-room', `${Math.max(room, 0)}px`);
	};
	// The panel itself can be what makes its column tall, so a new window size
	// is measured with the panel out of the way.
	const measure = () => {
		panel.style.setProperty('--panel-room', '0px');
		write();
	};

	measure();
	window.addEventListener('scroll', write, { passive: true });
	window.addEventListener('resize', measure);
	return () => {
		window.removeEventListener('scroll', write);
		window.removeEventListener('resize', measure);
	};
};
