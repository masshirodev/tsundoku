/**
 * The readers' bottom row on a phone scrolls sideways with its scrollbar
 * hidden, so this says whether more of it lies past the right edge:
 * `data-more="right"` on the row while it does, nothing once it is scrolled
 * to its end. The phone's CSS draws a fade from it (doc/READER.md, "A
 * phone's bottom row scrolls"). A fade drawn with the row's own background
 * (`background-attachment: local`) would sit under the cells, and a pressed
 * cell (`--surface-inverse`) at the edge would paint over it; one drawn
 * from this attribute sits over them.
 *
 * It reads on a scroll, on a resize of the row or of a cell (a label that
 * changes, the face arriving), and when cells come and go, since each of
 * those moves the end. 1px of slack: a
 * row scrolled to its end on a fractional width rounds short of it.
 */
export function moreEdge(row: HTMLElement) {
	const read = () => {
		const more = row.scrollLeft + row.clientWidth < row.scrollWidth - 1;
		if (more) row.dataset.more = 'right';
		else delete row.dataset.more;
	};
	read();
	row.addEventListener('scroll', read, { passive: true });
	const resized = new ResizeObserver(read);
	const watch = () => {
		resized.disconnect();
		resized.observe(row);
		for (const cell of row.children) resized.observe(cell);
	};
	watch();
	const changed = new MutationObserver(() => {
		watch();
		read();
	});
	changed.observe(row, { childList: true });
	return {
		destroy() {
			row.removeEventListener('scroll', read);
			resized.disconnect();
			changed.disconnect();
		}
	};
}
