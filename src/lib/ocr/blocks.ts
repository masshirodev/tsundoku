import type { Inset } from '$lib/reader/crop';

/**
 * Text blocks on a page (doc/LANGUAGES.md, "OCR"; doc/JAPANESE.md, "The tap
 * rule"). Pure and the same for every language: the workstation stores what a
 * pack's OCR read in this shape, and the image reader draws and hit-tests
 * from it.
 */

/** One speech bubble or caption. */
export type TextBlock = {
	/** Left, top, width, height: fractions of the page, so any size it's drawn at fits. */
	box: [number, number, number, number];
	vertical: boolean;
	/** The lines, top to bottom (or right to left, vertical), as read. */
	lines: string[];
};

/** The block under a point on the page (fractions), the smallest if they overlap. */
export function blockAt(blocks: TextBlock[], x: number, y: number): TextBlock | null {
	let hit: TextBlock | null = null;
	for (const b of blocks) {
		const [bx, by, bw, bh] = b.box;
		if (x < bx || y < by || x > bx + bw || y > by + bh) continue;
		if (!hit || bw * bh < hit.box[2] * hit.box[3]) hit = b;
	}
	return hit;
}

/** A block's text as one run, for the tokenizer: its lines joined. */
export const blockText = (b: TextBlock) => b.lines.join('');

/**
 * A block's box on the drawn image, in fractions of it, once a crop takes the
 * image's plain border away (doc/READER.md, "Crop borders"): null when the
 * block falls outside what's shown.
 */
export function boxInCrop(
	box: [number, number, number, number],
	inset: [number, number, number, number] | null
): [number, number, number, number] | null {
	if (!inset) return box;
	const [t, r, b, l] = inset;
	const w = 1 - l - r;
	const h = 1 - t - b;
	const x = (box[0] - l) / w;
	const y = (box[1] - t) / h;
	const bw = box[2] / w;
	const bh = box[3] / h;
	if (x + bw <= 0 || y + bh <= 0 || x >= 1 || y >= 1) return null;
	return [x, y, bw, bh];
}

/** READING's BLOCKS row: when the blocks are outlined. Default WITH CONTROLS. */
export type BlocksShown = 'controls' | 'always' | 'never';

export const outlined = (shown: BlocksShown, controls: boolean) =>
	shown === 'always' || (shown === 'controls' && controls);

/** A block where it's drawn: its box in fractions of what's shown of the page. */
export type ShownBlock = { index: number; box: [number, number, number, number] };

/** A page's blocks in what's shown of it, once a crop takes the border off. */
export function shownBlocks(blocks: TextBlock[] | null, inset: Inset | null): ShownBlock[] {
	const out: ShownBlock[] = [];
	(blocks ?? []).forEach((b, index) => {
		const box = boxInCrop(b.box, inset);
		if (box) out.push({ index, box });
	});
	return out;
}

/** The block under a point (fractions of what's shown), the smallest where they overlap. */
export function hitBlock(shown: ShownBlock[], x: number, y: number): ShownBlock | null {
	let hit: ShownBlock | null = null;
	for (const b of shown) {
		const [bx, by, bw, bh] = b.box;
		if (x < bx || y < by || x > bx + bw || y > by + bh) continue;
		if (!hit || bw * bh < hit.box[2] * hit.box[3]) hit = b;
	}
	return hit;
}

/** An outline to draw: the selected block in the accent, the rest in ink. */
export type Ring = { box: [number, number, number, number]; selected: boolean };

export function rings(shown: ShownBlock[], all: boolean, selected: number | null): Ring[] {
	return shown
		.filter((b) => all || b.index === selected)
		.map((b) => ({ box: b.box, selected: b.index === selected }));
}
