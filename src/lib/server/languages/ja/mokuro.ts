import type { TextBlock } from '../../../ocr/blocks.ts';
import type { PageBlocks } from '../../ocr/queue.ts';

/**
 * mokuro's output, as the Japanese pack reads it (doc/JAPANESE.md, "OCR").
 * Pure: the runner (`./ocr.ts`) parses each `.mokuro` file into these, and the
 * shared OCR code stores what they make of it.
 */

/** A page as mokuro 0.2 writes it in a `.mokuro` file. */
export type MokuroPage = {
	img_path: string;
	img_width: number;
	img_height: number;
	blocks: { box: [number, number, number, number]; vertical: boolean; lines: string[] }[];
};

const round = (n: number) => Math.round(n * 10000) / 10000;

/** A mokuro page's blocks, in fractions of the page; empty ones dropped. */
export function blocksOf(page: MokuroPage): TextBlock[] {
	const w = page.img_width;
	const h = page.img_height;
	if (!(w > 0 && h > 0)) return [];
	return page.blocks
		.map((b): TextBlock => {
			const [x1, y1, x2, y2] = b.box;
			return {
				box: [round(x1 / w), round(y1 / h), round((x2 - x1) / w), round((y2 - y1) / h)],
				vertical: !!b.vertical,
				lines: b.lines.map((l) => l.trim()).filter(Boolean)
			};
		})
		.filter((b) => b.lines.length > 0 && b.box[2] > 0 && b.box[3] > 0);
}

/**
 * The page a mokuro page is: the batch names each page by its index
 * (`0012.png` is page 12, 0-based). Null for anything else.
 */
export function pageIndexOf(imgPath: string): number | null {
	const m = /(?:^|\/)(\d+)\.[a-z0-9]+$/i.exec(imgPath);
	return m ? Number(m[1]) : null;
}

/** A chapter's mokuro pages as the shared store takes them; a page it can't place is left out. */
export function pagesOf(pages: MokuroPage[]): PageBlocks[] {
	return pages.flatMap((p) => {
		const page = pageIndexOf(p.img_path);
		return page === null ? [] : [{ page, blocks: blocksOf(p) }];
	});
}
